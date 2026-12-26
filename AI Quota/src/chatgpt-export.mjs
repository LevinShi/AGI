import {execFile} from 'node:child_process';
import {readdir, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const run = promisify(execFile);
const extractor = fileURLToPath(new URL('./chatgpt-export.py', import.meta.url));
const exportName = /^[a-f0-9]{16,}-(\d{4}-\d{2}-\d{2})-\d{2}-\d{2}-\d{2}-[a-f0-9-]+\.zip$/i;
const empty = {tokens:null, requests:null, messages:null, latestMessageDay:null, exportedThrough:null};

export function createChatExportReader(directory) {
  let currentKey, currentRead;
  return async ({start,end}) => {
    if (!directory) return {...empty};
    try {
      const entries = await readdir(directory,{withFileTypes:true});
      const names = entries.filter(e => e.isFile() && exportName.test(e.name)).map(e => e.name).sort();
      if (!names.length) return {...empty};
      const paths = names.map(name => join(directory,name));
      const stats = await Promise.all(paths.map(path => stat(path)));
      const key = JSON.stringify(names.map((name,i) => [name,stats[i].mtimeMs,stats[i].size]));
      if (key !== currentKey) {
        currentKey = key;
        currentRead = run('/usr/bin/python3',[extractor,...paths],{timeout:120000,maxBuffer:3*1024*1024})
          .then(({stdout}) => JSON.parse(stdout));
      }
      const {days,exportDate} = await currentRead;
      const dates = Object.keys(days).sort();
      if (!dates.length) return {...empty,exportDate};
      const localDay = time => new Date(time + 8 * 3600000).toISOString().slice(0,10);
      const first = localDay(start), last = localDay(end), latestMessageDay = dates.at(-1);
      const count = dates.reduce((n,d) => n + (d >= first && d <= last ? days[d] : 0),0);
      // Export filenames have no documented timezone. Only dated, observed activity establishes coverage.
      return {...empty,exportDate,latestMessageDay,messages:first <= latestMessageDay ? count : null};
    } catch {
      currentKey = undefined;
      return {...empty};
    }
  };
}
