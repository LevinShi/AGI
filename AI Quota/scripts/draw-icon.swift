import AppKit

struct Palette {
    let bg, primary, dim, tail: Int
    let alpha: CGFloat
}
let palettes = [
    "terracotta": Palette(bg:0xD97757, primary:0xFAF9F5, dim:0xFAF9F5, tail:0xFAF9F5, alpha:0.34),
    "parchment": Palette(bg:0xFAF9F5, primary:0xD97757, dim:0xD97757, tail:0xD97757, alpha:0.28),
    "obsidian": Palette(bg:0x1E1E1D, primary:0xD97757, dim:0xD97757, tail:0xD97757, alpha:0.26),
    "sage": Palette(bg:0x2C4A3E, primary:0xF2EFE9, dim:0xB5D4BC, tail:0xF2EFE9, alpha:0.32),
    "slate": Palette(bg:0x2E3A47, primary:0xF4F1EA, dim:0xF4F1EA, tail:0xD97757, alpha:0.30)
]
func color(_ rgb: Int, _ alpha: CGFloat = 1) -> NSColor {
    NSColor(srgbRed: CGFloat(rgb >> 16)/255, green: CGFloat((rgb >> 8) & 255)/255,
            blue: CGFloat(rgb & 255)/255, alpha: alpha)
}
let variant = CommandLine.arguments.dropFirst(2).first ?? "terracotta"
guard (2...3).contains(CommandLine.arguments.count), let palette = palettes[variant] else {
    fputs("Usage: swift scripts/draw-icon.swift <output.iconset> [terracotta|parchment|obsidian|sage|slate]\n", stderr)
    exit(64)
}
let output = CommandLine.arguments[1]
try FileManager.default.createDirectory(atPath: output, withIntermediateDirectories: true)
for size in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let pixels = size * scale
        let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels,
          bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
          colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        let rep = bitmap.retagging(with: .sRGB)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        let transform = AffineTransform(scale: CGFloat(pixels) / 1024)
        (transform as NSAffineTransform).concat()
        let rect = NSRect(x:62, y:62, width:900, height:900)
        color(palette.bg).setFill()
        NSBezierPath(roundedRect:rect, xRadius:196, yRadius:196).fill()
        if variant == "parchment" {
            let rim = NSBezierPath(roundedRect:rect.insetBy(dx:10,dy:10), xRadius:186, yRadius:186)
            rim.lineWidth = 16
            color(palette.primary).setStroke()
            rim.stroke()
        }
        for i in 0..<12 {
            let theta = Double(i) * 30.0 * .pi / 180.0
            func point(_ r: Double) -> NSPoint {
                NSPoint(x:512 + cos(theta)*r, y:512 + sin(theta)*r)
            }
            let tick = NSBezierPath()
            tick.move(to:point(162))
            tick.line(to:point(i == 11 ? 386 : 328))
            tick.lineWidth = 56
            tick.lineCapStyle = .round
            let ink = i < 3 ? color(palette.dim,palette.alpha) : color(i == 11 ? palette.tail : palette.primary)
            ink.setStroke()
            tick.stroke()
        }
        NSGraphicsContext.restoreGraphicsState()
        let filename = "icon_\(size)x\(size)\(scale == 2 ? "@2x" : "").png"
        try rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: output).appendingPathComponent(filename))
    }
}
