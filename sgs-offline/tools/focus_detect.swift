#!/usr/bin/env swift
// focus_detect.swift — 用 macOS Vision / CoreImage 检测 seat 立绘的人脸，输出归一化 bbox。
//
// 用法:
//   swift tools/focus_detect.swift <manifest.json> <out.json> [--root DIR] [--scale N]
//
// manifest.json: [{"id":1,"name":"刘备","file":"assets/seat/001.png"}, ...]
// --root 指定 file 的解析根（默认当前工作目录，即 sgs-offline/）
// --scale 额外在小图放大 N 倍后重跑一次（默认 2，提高小图召回）
//
// 检测策略（多路合并，按 IoU 去重，取面积最大的一张脸）：
//   1. VNDetectFaceRectanglesRequest，currentRevision
//   2. 同上 revision 1
//   3. 同上 revision 2
//   4. CIDetector(CIDetectorTypeFace, high)
//   5. 裁掉下部、只保留上部 62% 再检测（脸在画面上部，相对变大）
//   6. 整图放大 N 倍再检测
//
// 输出: [{"id":1,"name":"刘备","file":"assets/seat/001.png","width":139,"height":214,
//         "faces":1,"faceX":0.53,"faceY":0.90,"boxW":0.12,"boxH":0.18,
//         "sources":["vn3","cidetector"],"agree":2,
//         "allFaces":[{"x":..,"y":..,"w":..,"h":..,"src":"vn3"}]}]
// 没检测到人脸时 faces=0，faceX/faceY/boxW/boxH 为 null。
//
// 坐标约定：全部归一化到 [0,1]，原点左下（Vision 约定），midX 即横向占比。
// 注意：assets/big/ 与 assets/seat/ 不是同一裁剪（seat 是更紧的上半身裁切），
//      坐标不能互换，这里只处理传入的 file。

import Foundation
import CoreGraphics
import CoreImage
import ImageIO
import Vision

struct Item { let id: Int; let name: String; let file: String }
struct Face {
    var x: Double, y: Double, w: Double, h: Double
    var src: String
    var midX: Double { x + w / 2 }
    var area: Double { w * h }
}

func loadManifest(_ path: String) throws -> [Item] {
    let data = try Data(contentsOf: URL(fileURLWithPath: path))
    let arr = try JSONSerialization.jsonObject(with: data) as? [[String: Any]] ?? []
    return arr.map {
        Item(id: $0["id"] as? Int ?? 0,
             name: $0["name"] as? String ?? "",
             file: $0["file"] as? String ?? "")
    }
}

func cgImage(at path: String) -> CGImage? {
    guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil) else { return nil }
    return CGImageSourceCreateImageAtIndex(src, 0, nil)
}

func upscale(_ im: CGImage, _ f: Int) -> CGImage {
    guard f > 1 else { return im }
    let w = im.width * f, h = im.height * f
    guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8,
                              bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                              bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return im }
    ctx.interpolationQuality = .high
    ctx.draw(im, in: CGRect(x: 0, y: 0, width: w, height: h))
    return ctx.makeImage() ?? im
}

/// 按归一化矩形裁剪（原点左下，与 Vision 一致）。
func crop(_ im: CGImage, _ r: CGRect) -> CGImage? {
    let W = Double(im.width), H = Double(im.height)
    let rect = CGRect(x: r.minX * W, y: r.minY * H, width: r.width * W, height: r.height * H).integral
    let clamped = rect.intersection(CGRect(x: 0, y: 0, width: W, height: H))
    guard clamped.width >= 8, clamped.height >= 8 else { return nil }
    return im.cropping(to: clamped)
}

let ciContext = CIContext(options: [:])
let ciDetector = CIDetector(ofType: CIDetectorTypeFace, context: ciContext,
                            options: [CIDetectorAccuracy: CIDetectorAccuracyHigh])

func visionFaces(_ im: CGImage, revision: Int?, tag: String) -> [Face] {
    let req = VNDetectFaceRectanglesRequest()
    if let rev = revision, rev <= VNDetectFaceRectanglesRequest.currentRevision {
        req.revision = rev
    }
    let handler = VNImageRequestHandler(cgImage: im, options: [:])
    do { try handler.perform([req]) } catch { return [] }
    return (req.results ?? []).map {
        let b = $0.boundingBox
        return Face(x: Double(b.minX), y: Double(b.minY),
                    w: Double(b.width), h: Double(b.height), src: tag)
    }
}

func cidFaces(_ im: CGImage) -> [Face] {
    guard let det = ciDetector else { return [] }
    let W = Double(im.width), H = Double(im.height)
    return det.features(in: CIImage(cgImage: im)).map { f in
        // CIDetector 的 bounds 是像素、原点左下
        let b = f.bounds
        return Face(x: Double(b.minX) / W, y: Double(b.minY) / H,
                    w: Double(b.width) / W, h: Double(b.height) / H, src: "cidetector")
    }
}

func iou(_ a: Face, _ b: Face) -> Double {
    let x0 = max(a.x, b.x), y0 = max(a.y, b.y)
    let x1 = min(a.x + a.w, b.x + b.w), y1 = min(a.y + a.h, b.y + b.h)
    let iw = max(0, x1 - x0), ih = max(0, y1 - y0)
    let inter = iw * ih
    let uni = a.area + b.area - inter
    return uni <= 0 ? 0 : inter / uni
}

/// 合并多路候选：IoU>0.45 视为同一张脸，保留面积最大的框并记录来源。
func merge(_ faces: [Face]) -> [Face] {
    var kept: [Face] = []
    for f in faces.sorted(by: { $0.area > $1.area }) {
        if let idx = kept.firstIndex(where: { iou($0, f) > 0.45 }) {
            if !kept[idx].src.contains(f.src) {
                kept[idx].src += "+" + f.src
            }
        } else {
            kept.append(f)
        }
    }
    return kept
}

func jsonEscape(_ s: String) -> String {
    var out = "\""
    for ch in s.unicodeScalars {
        switch ch {
        case "\"": out += "\\\""
        case "\\": out += "\\\\"
        case "\n": out += "\\n"
        case "\r": out += "\\r"
        case "\t": out += "\\t"
        default:
            if ch.value < 0x20 { out += String(format: "\\u%04x", ch.value) }
            else { out.unicodeScalars.append(ch) }
        }
    }
    return out + "\""
}

func fmt(_ v: Double?) -> String {
    guard let v = v else { return "null" }
    return String(format: "%.5f", v)
}

// ---------------- main ----------------
let args = CommandLine.arguments
guard args.count >= 3 else {
    FileHandle.standardError.write(
        "usage: focus_detect.swift <manifest.json> <out.json> [--root DIR] [--scale N]\n".data(using: .utf8)!)
    exit(2)
}
let manifestPath = args[1]
let outPath = args[2]
var root = FileManager.default.currentDirectoryPath
var extraScale = 2
var i = 3
while i < args.count {
    switch args[i] {
    case "--root" where i + 1 < args.count: root = args[i + 1]; i += 2
    case "--scale" where i + 1 < args.count: extraScale = Int(args[i + 1]) ?? 2; i += 2
    default: i += 1
    }
}

let items = try loadManifest(manifestPath)
var out: [String] = []
var detected = 0, missing = 0

for it in items {
    let path = (root as NSString).appendingPathComponent(it.file)
    guard let img = cgImage(at: path) else {
        missing += 1
        FileHandle.standardError.write("WARN cannot load \(it.file)\n".data(using: .utf8)!)
        out.append("""
        {"id":\(it.id),"name":\(jsonEscape(it.name)),"file":\(jsonEscape(it.file)),"width":0,"height":0,\
        "faces":0,"faceX":null,"faceY":null,"boxW":null,"boxH":null,"sources":[],"agree":0,"allFaces":[]}
        """)
        continue
    }

    var cands: [Face] = []
    cands += visionFaces(img, revision: nil, tag: "vn\(VNDetectFaceRectanglesRequest.currentRevision)")
    cands += visionFaces(img, revision: 1, tag: "vn1")
    cands += visionFaces(img, revision: 2, tag: "vn2")
    cands += cidFaces(img)
    // 上部 62% 裁剪后检测，再映射回整图坐标
    let topBox = CGRect(x: 0, y: 0.38, width: 1, height: 0.62)
    if let top = crop(img, topBox) {
        cands += visionFaces(top, revision: nil, tag: "vnTop").map {
            Face(x: $0.x, y: 0.38 + $0.y * 0.62, w: $0.w, h: $0.h * 0.62, src: "vnTop")
        }
    }
    if extraScale > 1 {
        cands += visionFaces(upscale(img, extraScale), revision: nil, tag: "vnX\(extraScale)")
    }

    // 过滤明显不可能是人脸的小框/畸形框
    let filtered = cands.filter {
        $0.w > 0.02 && $0.h > 0.02 && $0.area < 0.30 && $0.w < 0.6 && $0.h < 0.6
    }
    let faces = merge(filtered).sorted { $0.area > $1.area }

    if let f = faces.first {
        detected += 1
        let agree = Set(f.src.split(separator: "+").map(String.init)).count
        let all = faces.prefix(6).map {
            "{\"x\":\(fmt($0.x)),\"y\":\(fmt($0.y)),\"w\":\(fmt($0.w)),\"h\":\(fmt($0.h)),\"src\":\(jsonEscape($0.src))}"
        }.joined(separator: ",")
        out.append("""
        {"id":\(it.id),"name":\(jsonEscape(it.name)),"file":\(jsonEscape(it.file)),"width":\(img.width),"height":\(img.height),\
        "faces":\(faces.count),"faceX":\(fmt(f.midX)),"faceY":\(fmt(f.y + f.h / 2)),"boxW":\(fmt(f.w)),"boxH":\(fmt(f.h)),\
        "sources":[\(f.src.split(separator: "+").map { jsonEscape(String($0)) }.joined(separator: ","))],"agree":\(agree),"allFaces":[\(all)]}
        """)
    } else {
        missing += 1
        out.append("""
        {"id":\(it.id),"name":\(jsonEscape(it.name)),"file":\(jsonEscape(it.file)),"width":\(img.width),"height":\(img.height),\
        "faces":0,"faceX":null,"faceY":null,"boxW":null,"boxH":null,"sources":[],"agree":0,"allFaces":[]}
        """)
    }
}

let body = "[\n" + out.joined(separator: ",\n") + "\n]\n"
try body.write(toFile: outPath, atomically: true, encoding: .utf8)
FileHandle.standardError.write("detected \(detected)/\(items.count), no-face \(missing)\n".data(using: .utf8)!)
