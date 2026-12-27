package main

// JPEG 元数据保留：只用标准库，按 JPEG 段边界读写，不解码 EXIF/ICC 内容。
//
// 范围（2026-12-06 阶段 333 任务 1 与主控对齐）：
//   - JPEG：APP1「Exif\0\0」与 APP2「ICC_PROFILE\0」可保留。
//   - PNG iCCP：不在本开关范围内（Go image/png 重编码会丢 iCCP，前端文案已标注）。
//
// 隐私默认：keepMeta 由前端默认关闭的开关驱动；这一段代码本身不做策略判断。

import (
	"bytes"
	"encoding/binary"
	"errors"
)

var errBadJPEG = errors.New("not a JPEG stream")

const (
	markerAPP1 = 0xE1
	markerAPP2 = 0xE2
	exifHeader = "Exif\x00\x00"
	iccHeader  = "ICC_PROFILE\x00"
)

type jpegSegment struct {
	marker  byte
	payload []byte // 段长度之后的内容，含 Exif/ICC 标识头
}

// readJPEGMetadata 扫描 SOI..SOS 之间的 APP 段，取出 EXIF/ICC。
// 不信任输入：长度越界、标记断裂都按「没有元数据」处理，绝不让压缩失败。
func readJPEGMetadata(data []byte) []jpegSegment {
	if len(data) < 4 || data[0] != 0xFF || data[1] != 0xD8 {
		return nil
	}
	var segs []jpegSegment
	for i := 2; i+4 <= len(data); {
		if data[i] != 0xFF {
			break
		}
		m := data[i+1]
		if m == 0xD9 || m == 0xDA { // EOI / SOS：图像数据开始，后面不再是 APP 段
			break
		}
		if m == 0xFF { // fill byte，跳到真正的标记
			i++
			continue
		}
		n := int(binary.BigEndian.Uint16(data[i+2 : i+4]))
		if n < 2 || i+2+n > len(data) {
			break
		}
		payload := data[i+4 : i+2+n]
		if (m == markerAPP1 && bytes.HasPrefix(payload, []byte(exifHeader))) ||
			(m == markerAPP2 && bytes.HasPrefix(payload, []byte(iccHeader))) {
			segs = append(segs, jpegSegment{marker: m, payload: append([]byte(nil), payload...)})
		}
		i += 2 + n
	}
	return segs
}

// injectJPEGMetadata 把段插回 SOI 之后（跳过已有 APP0/JFIF，保持 JFIF 在最前）。
// 段长度是 16 位大端，单段超 65533 字节只能跳过 —— 宁可少带一项，也不写坏文件。
func injectJPEGMetadata(encoded []byte, segs []jpegSegment) ([]byte, error) {
	if len(segs) == 0 {
		return encoded, nil
	}
	if len(encoded) < 4 || encoded[0] != 0xFF || encoded[1] != 0xD8 {
		return nil, errBadJPEG
	}
	pos := 2
	// 先确认 APP0 的标记 + 2 字节长度字段都在界内再读。截断输入（例如
	// FF D8 FF E0 只有 4 字节）直接按「没有 APP0」处理，插到 SOI 之后即可；
	// 早先这里无条件切 encoded[4:6]，遇到这种输入会 slice 越界 panic。
	if pos+4 <= len(encoded) && encoded[pos] == 0xFF && encoded[pos+1] == 0xE0 {
		n := int(binary.BigEndian.Uint16(encoded[pos+2 : pos+4]))
		if n >= 2 && pos+2+n <= len(encoded) {
			pos += 2 + n
		}
	}

	extra := 0
	for _, s := range segs {
		extra += 4 + len(s.payload)
	}
	var buf bytes.Buffer
	buf.Grow(len(encoded) + extra)
	buf.Write(encoded[:pos])
	var length [2]byte
	for _, s := range segs {
		if len(s.payload)+2 > 0xFFFF {
			continue
		}
		binary.BigEndian.PutUint16(length[:], uint16(len(s.payload)+2))
		buf.WriteByte(0xFF)
		buf.WriteByte(s.marker)
		buf.Write(length[:])
		buf.Write(s.payload)
	}
	buf.Write(encoded[pos:])
	return buf.Bytes(), nil
}

// metadataBytes 是回插后这些段占用的总字节数（2 字节标记 + 2 字节长度 + 负载）。
// compressImageToTarget 直接用「注入后再比较长度」实现预算扣除，这里主要供诊断。
func metadataBytes(segs []jpegSegment) int {
	total := 0
	for _, s := range segs {
		total += 4 + len(s.payload)
	}
	return total
}

// resetOrientation 把 EXIF IFD0 的 Orientation(0x0112, SHORT, count=1) 置 1。
// 缩图后像素已经按正向重排，还留着「显示时转 90°」会让照片在查看器里躺倒。
// 只改 IFD0 的那一个内联值，不动其他 EXIF 结构；结构不认识时整段按原样留着
// （少改比改错安全），调用方会同时收到说明边界的 note。
func resetOrientation(segs []jpegSegment) []jpegSegment {
	out := make([]jpegSegment, 0, len(segs))
	for _, s := range segs {
		if s.marker != markerAPP1 || !bytes.HasPrefix(s.payload, []byte(exifHeader)) {
			out = append(out, s)
			continue
		}
		b := append([]byte(nil), s.payload...)
		base := len(exifHeader)
		if base+8 > len(b) {
			out = append(out, s)
			continue
		}
		little := b[base] == 'I' && b[base+1] == 'I'
		big := b[base] == 'M' && b[base+1] == 'M'
		if !little && !big {
			out = append(out, s)
			continue
		}
		order := binary.ByteOrder(binary.BigEndian)
		if little {
			order = binary.LittleEndian
		}
		if order.Uint16(b[base+2:base+4]) != 42 { // TIFF magic
			out = append(out, s)
			continue
		}
		ifd := base + int(order.Uint32(b[base+4:base+8]))
		if ifd < 0 || ifd+2 > len(b) {
			out = append(out, s)
			continue
		}
		count := int(order.Uint16(b[ifd : ifd+2]))
		for j := 0; j < count; j++ {
			e := ifd + 2 + j*12
			if e+12 > len(b) {
				break
			}
			if order.Uint16(b[e:e+2]) != 0x0112 ||
				order.Uint16(b[e+2:e+4]) != 3 ||
				order.Uint32(b[e+4:e+8]) != 1 {
				continue
			}
			if little {
				b[e+8], b[e+9] = 1, 0
			} else {
				b[e+8], b[e+9] = 0, 1
			}
			s.payload = b
			break
		}
		out = append(out, s)
	}
	return out
}


// summarizeJPEGMetadata 返回压缩前的脱敏元数据摘要（只回答“有没有”，不含任何字段值/路径）。
// 仅 JPEG 的 EXIF APP1 参与；解析失败一律按空处理，绝不让压缩失败。
func summarizeJPEGMetadata(data []byte) []string {
	segs := readJPEGMetadata(data)
	for _, seg := range segs {
		if seg.marker == markerAPP1 && bytes.HasPrefix(seg.payload, []byte(exifHeader)) {
			return summarizeExif(seg.payload)
		}
	}
	return nil
}

func summarizeExif(payload []byte) []string {
	base := len(exifHeader)
	if len(payload) < base+8 {
		return nil
	}
	var order binary.ByteOrder = binary.BigEndian
	if payload[base] == 'I' && payload[base+1] == 'I' {
		order = binary.LittleEndian
	} else if !(payload[base] == 'M' && payload[base+1] == 'M') {
		return nil
	}
	if order.Uint16(payload[base+2:base+4]) != 42 {
		return nil
	}
	flags := map[string]bool{}
	ifd0 := base + int(order.Uint32(payload[base+4:base+8]))
	readExifIFD(payload, order, base, ifd0, 0, flags)
	labels := make([]string, 0, 4)
	for _, key := range []string{"GPS", "Camera", "Taken Date", "Software"} {
		if flags[key] {
			labels = append(labels, key)
		}
	}
	return labels
}

func readExifIFD(payload []byte, order binary.ByteOrder, base, off, depth int, flags map[string]bool) {
	if depth > 2 || off < base || off+2 > len(payload) {
		return
	}
	count := int(order.Uint16(payload[off : off+2]))
	if count > 512 {
		return
	}
	for i := 0; i < count; i++ {
		e := off + 2 + i*12
		if e+12 > len(payload) {
			return
		}
		tag := order.Uint16(payload[e : e+2])
		switch tag {
		case 0x010F, 0x0110: // Make / Model
			flags["Camera"] = true
		case 0x0131: // Software
			flags["Software"] = true
		case 0x0132, 0x9003, 0x9004: // DateTime / DateTimeOriginal / DateTimeDigitized
			flags["Taken Date"] = true
		case 0x8825: // GPS IFD pointer
			ptr := base + int(order.Uint32(payload[e+8:e+12]))
			if ptr >= base && ptr+2 <= len(payload) && order.Uint16(payload[ptr:ptr+2]) > 0 {
				flags["GPS"] = true
				readExifIFD(payload, order, base, ptr, depth+1, flags)
			}
		case 0x8769: // Exif IFD pointer
			ptr := base + int(order.Uint32(payload[e+8:e+12]))
			readExifIFD(payload, order, base, ptr, depth+1, flags)
		}
	}
}
