// Rocktier 家族应用图标生成器（macOS HIG + Windows 标准）
//
// 输入：一张 2048×2048 的全幅母版 PNG（来自 designs/rocktier-8-logos-2026-12-05.fig
//       中对应 icon-* 节点的 10.24 倍导出，图形已自带 23% 圆角与透明四角）。
// 输出（只覆盖目录里已经存在同名文件，不新增文件）：
//   macOS：1024 画布 / 824 实体 + 柔和投影，iconset → icon.icns
//   Windows：全幅方图 16–1024 PNG、13 档 PNG 压缩 icon.ico、UWP Square*/Store/Wide
//   官网：favicon-32.png / apple-touch-icon.png（全幅，交给浏览器和 iOS 自行裁切）
//
// 用法：swift scripts/gen-app-icons.swift <母版.png> <icons 目录> [favicon 目录|-] [ring|lift|ring,lift]
//   ring：白底图标逐尺寸画 1px、12% 黑圆角描边（浅色标题栏 / 白色 Explorer 上边界不再消失）
//   lift：提亮中性暗灰（Pic2WebP 背卡），16–24px 不再糊成一块

import AppKit
import Foundation

func die(_ msg: String) -> Never {
    FileHandle.standardError.write((msg + "\n").data(using: .utf8)!)
    exit(1)
}

let args = CommandLine.arguments
guard args.count >= 3 else {
    die("usage: gen-app-icons.swift <master.png> <icons-dir> [favicon-dir|-]")
}
let masterPath = args[1]
let iconsDir = URL(fileURLWithPath: args[2], isDirectory: true)
let faviconDir: URL? = args.count > 3 && args[3] != "-"
    ? URL(fileURLWithPath: args[3], isDirectory: true) : nil
let adjust = args.count > 4 ? args[4] : ""

guard let loadedMaster = NSImage(contentsOfFile: masterPath) else { die("cannot load \(masterPath)") }

// 提亮中性灰（Pic2WebP 暗灰背卡）：只动 50–130 的低饱和像素，
// 深底与白卡不受影响。在母版上做一次，所有尺寸共享同一份颜色。
func liftGray(_ img: NSImage) -> NSImage {
    guard let tiff = img.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
          let data = rep.bitmapData else { return img }
    let spp = rep.samplesPerPixel
    let w = rep.pixelsWide, h = rep.pixelsHigh
    for y in 0..<h {
        let row = data + y * rep.bytesPerRow
        for x in 0..<w {
            let p = row + x * spp
            if spp >= 4 && p[3] < 16 { continue }
            let r = Int(p[0]), g = Int(p[1]), b = Int(p[2])
            let mx = max(r, max(g, b)), mn = min(r, min(g, b))
            if mx - mn <= 12 && mn >= 50 && mx <= 130 {
                var v = Int(Double(mn) * 1.65 + 28)
                if v > 205 { v = 205 }
                p[0] = UInt8(v); p[1] = UInt8(v); p[2] = UInt8(v)
            }
        }
    }
    let out = NSImage(size: img.size)
    out.addRepresentation(rep)
    return out
}

let master = adjust.contains("lift") ? liftGray(loadedMaster) : loadedMaster

// MARK: - 缩放（逐级减半，避免大倍率一次性降采样糊掉细线）

func bitmap(_ w: Int, _ h: Int) -> NSBitmapImageRep {
    guard let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h,
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
    ) else { die("bitmap alloc failed \(w)x\(h)") }
    return rep
}

func drawImage(_ img: NSImage, into rep: NSBitmapImageRep, rect: NSRect, shadow: NSShadow? = nil, clipRadius: CGFloat? = nil) {
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    NSGraphicsContext.current?.imageInterpolation = .high
    NSGraphicsContext.current?.shouldAntialias = true
    if let radius = clipRadius {
        NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius).addClip()
    }
    shadow?.set()
    img.draw(in: rect, from: NSRect(origin: .zero, size: img.size),
             operation: .sourceOver, fraction: 1.0)
    NSGraphicsContext.restoreGraphicsState()
}

func resized(_ img: NSImage, size: Int) -> NSImage {
    var current = img
    var w = Int(img.size.width.rounded())
    while w > size * 2 {
        let half = max(size, w / 2)
        let rep = bitmap(half, half)
        drawImage(current, into: rep, rect: NSRect(x: 0, y: 0, width: half, height: half))
        current = NSImage(size: NSSize(width: half, height: half))
        current.addRepresentation(rep)
        w = half
    }
    let rep = bitmap(size, size)
    drawImage(current, into: rep, rect: NSRect(x: 0, y: 0, width: size, height: size))
    let out = NSImage(size: NSSize(width: size, height: size))
    out.addRepresentation(rep)
    return out
}

func pngData(_ img: NSImage) -> Data {
    guard let tiff = img.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
          let data = rep.representation(using: .png, properties: [:]) else { die("png encode failed") }
    return data
}

func write(_ img: NSImage, to url: URL) {
    try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try! pngData(img).write(to: url)
}

// 白底图标逐尺寸描边：1px、12% 黑，圆角半径与母版 23% 一致。
// 必须在小尺寸上直接画 —— 从大图缩放下来的 1px 到 16px 已经不存在了。
func ringOn(_ img: NSImage, size: Int) -> NSImage {
    guard adjust.contains("ring"), size <= 256 else { return img }
    let rep = bitmap(size, size)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    NSGraphicsContext.current?.imageInterpolation = .high
    NSGraphicsContext.current?.shouldAntialias = true
    img.draw(in: NSRect(x: 0, y: 0, width: size, height: size),
             from: NSRect(origin: .zero, size: img.size),
             operation: .sourceOver, fraction: 1.0)
    let inset: CGFloat = 0.5
    let rect = NSRect(x: inset, y: inset, width: CGFloat(size) - 1, height: CGFloat(size) - 1)
    let radius = max(2, (CGFloat(size) * 0.225).rounded())
    let path = NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius)
    path.lineWidth = 1
    NSColor(calibratedWhite: 0, alpha: 0.12).setStroke()
    path.stroke()
    NSGraphicsContext.restoreGraphicsState()
    let out = NSImage(size: NSSize(width: size, height: size))
    out.addRepresentation(rep)
    return out
}

// 全幅方图缓存（Windows / favicon 用）
var squareCache: [Int: NSImage] = [:]
func square(_ size: Int) -> NSImage {
    if let hit = squareCache[size] { return hit }
    let img = ringOn(resized(master, size: size), size: size)
    squareCache[size] = img
    return img
}

// MARK: - macOS：1024 画布，实体 824×824 居中（Apple HIG Big Sur/Tahoe 网格）

let macCanvas = 1024
let macBody = 824
let macMargin = CGFloat(macCanvas - macBody) / 2

func macMaster() -> NSImage {
    let rep = bitmap(macCanvas, macCanvas)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    NSGraphicsContext.current?.imageInterpolation = .high
    NSGraphicsContext.current?.shouldAntialias = true
    let shadow = NSShadow()
    shadow.shadowBlurRadius = 18
    shadow.shadowOffset = NSSize(width: 0, height: -8)
    shadow.shadowColor = NSColor(calibratedWhite: 0, alpha: 0.16)
    shadow.set()
    master.draw(in: NSRect(x: macMargin, y: macMargin, width: CGFloat(macBody), height: CGFloat(macBody)),
                from: NSRect(origin: .zero, size: master.size),
                operation: .sourceOver, fraction: 1.0)
    NSGraphicsContext.restoreGraphicsState()
    let img = NSImage(size: NSSize(width: macCanvas, height: macCanvas))
    img.addRepresentation(rep)
    return img
}

let mac = macMaster()

// MARK: - 写出

let fm = FileManager.default
var written: [String] = []

// 1) macOS .icns
if fm.fileExists(atPath: iconsDir.appendingPathComponent("icon.icns").path) {
    let iconset = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("rt-icns-\(UUID().uuidString).iconset")
    try? fm.createDirectory(at: iconset, withIntermediateDirectories: true)
    let pairs: [(String, Int)] = [
        ("icon_16x16.png", 16), ("icon_16x16@2x.png", 32),
        ("icon_32x32.png", 32), ("icon_32x32@2x.png", 64),
        ("icon_128x128.png", 128), ("icon_128x128@2x.png", 256),
        ("icon_256x256.png", 256), ("icon_256x256@2x.png", 512),
        ("icon_512x512.png", 512), ("icon_512x512@2x.png", 1024),
    ]
    for (name, size) in pairs {
        let img = size == 1024 ? mac : resized(mac, size: size)
        try! pngData(img).write(to: iconset.appendingPathComponent(name))
    }
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil")
    p.arguments = ["-c", "icns", "-o", iconsDir.appendingPathComponent("icon.icns").path, iconset.path]
    try! p.run()
    p.waitUntilExit()
    if p.terminationStatus != 0 { die("iconutil failed") }
    try? fm.removeItem(at: iconset)
    written.append("icon.icns")
}

// 2) 目录里已存在的 PNG，按文件名决定尺寸（全幅方图）
func sizeFromName(_ name: String) -> Int? {
    if name == "icon.png" || name == "logo.png" { return 512 }
    let base = name.replacingOccurrences(of: ".png", with: "")
    let parts = base.split(separator: "@")
    guard let dims = parts.first?.split(separator: "x"), dims.count == 2,
          let w = Int(dims[0]) else {
        if base.hasPrefix("Square"), let n = Int(base.dropFirst("Square".count).prefix(while: { $0.isNumber })) {
            return n
        }
        if base == "StoreLogo" { return 50 }
        return nil
    }
    let factor = parts.count > 1 ? Int(parts[1].dropLast()) ?? 1 : 1
    return w * factor
}

let existing = (try? fm.contentsOfDirectory(atPath: iconsDir.path)) ?? []
for name in existing.sorted() where name.hasSuffix(".png") && name != "Wide310x150Logo.png" {
    if let size = sizeFromName(name) {
        write(square(size), to: iconsDir.appendingPathComponent(name))
        written.append(name)
    }
}

// 3) Windows 宽幅磁贴：310×150，图标高 130 居中
if existing.contains("Wide310x150Logo.png") {
    let rep = bitmap(310, 150)
    let side: CGFloat = 130
    drawImage(square(260), into: rep,
              rect: NSRect(x: (310 - side) / 2, y: (150 - side) / 2, width: side, height: side))
    let img = NSImage(size: NSSize(width: 310, height: 150))
    img.addRepresentation(rep)
    write(img, to: iconsDir.appendingPathComponent("Wide310x150Logo.png"))
    written.append("Wide310x150Logo.png")
}

// 4) Windows .ico：13 档 PNG 负载（与仓库既有 ico 结构一致）
if existing.contains("icon.ico") {
    let sizes = [16, 20, 24, 30, 32, 36, 40, 42, 48, 64, 96, 128, 256]
    let payloads = sizes.map { pngData(square($0)) }
    var header = Data([0, 0, 1, 0])
    header.append(UInt16(payloads.count).littleEndianData)
    var offset = 6 + payloads.count * 16
    var body = Data()
    for (i, data) in payloads.enumerated() {
        let s = sizes[i]
        header.append(contentsOf: [UInt8(s >= 256 ? 0 : s), UInt8(s >= 256 ? 0 : s), 0, 0])
        header.append(contentsOf: [1, 0, 32, 0]) // planes=1, bpp=32
        header.append(UInt32(data.count).littleEndianData)
        header.append(UInt32(offset).littleEndianData)
        body.append(data)
        offset += data.count
    }
    try! (header + body).write(to: iconsDir.appendingPathComponent("icon.ico"))
    written.append("icon.ico")
}

// 5) 官网 favicon
if let dir = faviconDir {
    write(square(32), to: dir.appendingPathComponent("favicon-32.png"))
    write(square(180), to: dir.appendingPathComponent("apple-touch-icon.png"))
    written.append("favicon-32.png + apple-touch-icon.png")
}

extension FixedWidthInteger {
    var littleEndianData: Data {
        var v = self.littleEndian
        return Data(bytes: &v, count: MemoryLayout<Self>.size)
    }
}

print("✓ \(iconsDir.lastPathComponent): \(written.count) files → \(written.joined(separator: ", "))")
