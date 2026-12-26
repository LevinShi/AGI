"""Summarize dated user-message metadata from personal ChatGPT export archives."""
import collections
import datetime
import io
import json
import math
import os
import re
import sys
import zipfile

SINGAPORE = datetime.timezone(datetime.timedelta(hours=8))
PART = re.compile(r"conversations(?:[-_]\d+)?\.json")
EXPORT_DATE = re.compile(r"-(\d{4}-\d{2}-\d{2})-\d{2}-\d{2}-\d{2}-")


def conversations(stream):
    # Keep at most one conversation and a small read-ahead, including for multi-part exports.
    decoder = json.JSONDecoder()
    buffer = ""
    for chunk in iter(lambda: stream.read(262144), ""):
        buffer += chunk
        while buffer:
            buffer = buffer.lstrip(" \r\n\t[,")
            if buffer.startswith("]"):
                return
            if not buffer:
                break
            try:
                conversation, end = decoder.raw_decode(buffer)
            except json.JSONDecodeError:
                break
            if not isinstance(conversation, dict):
                raise ValueError("invalid conversation")
            yield conversation
            buffer = buffer[end:]
    if buffer.strip() != "]":
        raise ValueError("incomplete conversation export")


def read_messages(path):
    messages = {}
    with zipfile.ZipFile(path) as archive:
        parts = [part for part in archive.namelist() if PART.fullmatch(part)]
        if not parts:
            raise ValueError("no ChatGPT conversation export")
        for part in parts:
            with archive.open(part) as raw, io.TextIOWrapper(raw, encoding="utf-8-sig") as stream:
                for conversation in conversations(stream):
                    for node in (conversation.get("mapping") or {}).values():
                        msg = node.get("message") or {}
                        if (msg.get("author") or {}).get("role") != "user":
                            continue
                        meta = msg.get("metadata") or {}
                        if meta.get("is_visually_hidden_from_conversation") or meta.get("is_user_system_message"):
                            continue
                        stamp, ident = msg.get("create_time"), msg.get("id")
                        if not isinstance(ident, str) or not ident or type(stamp) not in (int, float) or not math.isfinite(stamp):
                            continue
                        try:
                            day = datetime.datetime.fromtimestamp(stamp, SINGAPORE).date().isoformat()
                        except (ValueError, OverflowError, OSError):
                            continue
                        messages.setdefault(ident, day)
    return messages


def main(paths):
    messages = {}
    export_dates = []
    for path in paths:
        try:
            batch = read_messages(path)
        except (OSError, zipfile.BadZipFile, ValueError, TypeError, AttributeError, RuntimeError):
            # An unfinished new download must not displace an old readable export.
            continue
        for ident, day in batch.items():
            messages.setdefault(ident, day)
        date_match = EXPORT_DATE.search(os.path.basename(path))
        if date_match:
            export_dates.append(date_match.group(1))
    return {"days": dict(collections.Counter(messages.values())), "exportDate": max(export_dates, default=None)}


if __name__ == "__main__":
    print(json.dumps(main(sys.argv[1:])))
