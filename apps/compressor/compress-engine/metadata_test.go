package main

// 阶段 333 任务 1：EXIF/ICC 保留开关的单测。
// 本机不装 Go（环境铁律），由 CI 的 Checks 工作流执行。

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"image/jpeg"
	"os"
	"path/filepath"
	"testing"
)

func testEXIFPayload(orientation uint16, little bool) []byte {
	b := append([]byte(nil), []byte(exifHeader)...)
	order := binary.ByteOrder(binary.BigEndian)
	if little {
		b = append(b, 'I', 'I')
		order = binary.LittleEndian
	} else {
		b = append(b, 'M', 'M')
	}
	var u16 [2]byte
	var u32 [4]byte
	order.PutUint16(u16[:], 42)
	b = append(b, u16[:]...)
	order.PutUint32(u32[:], 8)
	b = append(b, u32[:]...)
	order.PutUint16(u16[:], 1) // IFD0 entry count
	b = append(b, u16[:]...)
	order.PutUint16(u16[:], 0x0112) // Orientation
	b = append(b, u16[:]...)
	order.PutUint16(u16[:], 3) // SHORT
	b = append(b, u16[:]...)
	order.PutUint32(u32[:], 1) // count
	b = append(b, u32[:]...)
	order.PutUint16(u16[:], orientation)
	b = append(b, u16[:]...)
	b = append(b, 0, 0) // SHORT 的第二个字节位，凑满 12 字节 entry
	order.PutUint32(u32[:], 0) // 没有下一个 IFD
	b = append(b, u32[:]...)
	return b
}

func testJPEGWithMetadata(t *testing.T, w, h, orientation int) string {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.RGBA{
				R: uint8((x*37 + y*91) % 256),
				G: uint8((x*11 + y*29) % 256),
				B: uint8((x * y) % 256),
				A: 255,
			})
		}
	}
	var base bytes.Buffer
	if err := jpeg.Encode(&base, img, &jpeg.Options{Quality: 95}); err != nil {
		t.Fatal(err)
	}
	segs := []jpegSegment{
		{marker: markerAPP1, payload: testEXIFPayload(uint16(orientation), true)},
		{marker: markerAPP2, payload: append([]byte(iccHeader), bytes.Repeat([]byte{0x42}, 512)...)},
	}
	withMeta, err := injectJPEGMetadata(base.Bytes(), segs)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "meta.jpg")
	if err := os.WriteFile(path, withMeta, 0644); err != nil {
		t.Fatal(err)
	}
	return path
}

// payloadOrientation 从 APP1 payload 里直接读 IFD0 的 Orientation。
func payloadOrientation(payload []byte) (uint16, bool) {
	base := len(exifHeader)
	if len(payload) < base+8 {
		return 0, false
	}
	order := binary.ByteOrder(binary.BigEndian)
	if payload[base] == 'I' && payload[base+1] == 'I' {
		order = binary.LittleEndian
	}
	ifd := base + int(order.Uint32(payload[base+4:base+8]))
	if ifd+2 > len(payload) {
		return 0, false
	}
	count := int(order.Uint16(payload[ifd : ifd+2]))
	for j := 0; j < count; j++ {
		e := ifd + 2 + j*12
		if e+12 > len(payload) {
			break
		}
		if order.Uint16(payload[e:e+2]) == 0x0112 && order.Uint16(payload[e+2:e+4]) == 3 {
			return order.Uint16(payload[e+8 : e+10]), true
		}
	}
	return 0, false
}

func metaOf(t *testing.T, path string) []jpegSegment {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return readJPEGMetadata(data)
}

func TestKeepMetadataOptIn(t *testing.T) {
	off := cmdCompress(testJPEGWithMetadata(t, 400, 300, 6), "default", "medium", 0, false, "")
	if off.Error != "" || off.OutputPath == "" {
		t.Fatalf("default run failed: %+v", off)
	}
	if segs := metaOf(t, off.OutputPath); len(segs) != 0 {
		t.Fatalf("privacy default broken: %d metadata segments kept", len(segs))
	}

	on := cmdCompress(testJPEGWithMetadata(t, 400, 300, 6), "default", "medium", 0, true, "")
	if on.Error != "" || on.OutputPath == "" {
		t.Fatalf("opt-in run failed: %+v", on)
	}
	segs := metaOf(t, on.OutputPath)
	if len(segs) != 2 {
		t.Fatalf("want EXIF+ICC, got %d segments", len(segs))
	}
	foundEXIF := false
	for _, s := range segs {
		if s.marker == markerAPP1 {
			foundEXIF = true
			if v, ok := payloadOrientation(s.payload); !ok || v != 6 {
				t.Fatalf("EXIF Orientation changed without resize: %d / %v", v, ok)
			}
		}
		if s.marker == markerAPP2 && !bytes.HasPrefix(s.payload, []byte(iccHeader)) {
			t.Fatal("ICC payload lost its ICC_PROFILE header")
		}
	}
	if !foundEXIF {
		t.Fatal("EXIF segment missing")
	}
}

func TestOrientationResetWhenResized(t *testing.T) {
	// web 档长边上限 1920：2200px 源图必被缩放，Orientation 必须归 1。
	resized := cmdCompress(testJPEGWithMetadata(t, 2200, 1400, 6), "web", "medium", 0, true, "")
	if resized.Error != "" || resized.OutputPath == "" {
		t.Fatalf("web run failed: %+v", resized)
	}
	for _, s := range metaOf(t, resized.OutputPath) {
		if s.marker == markerAPP1 {
			if v, ok := payloadOrientation(s.payload); !ok || v != 1 {
				t.Fatalf("Orientation not reset after resize: %d / %v", v, ok)
			}
		}
	}

	// 大端 EXIF 也要能改到（字节序分支与默认关闭时的对照）。
	be := testEXIFPayload(8, false)
	out := resetOrientation([]jpegSegment{{marker: markerAPP1, payload: be}})
	if v, ok := payloadOrientation(out[0].payload); !ok || v != 1 {
		t.Fatalf("big-endian Orientation not reset: %d / %v", v, ok)
	}
}

func TestTargetBudgetIncludesMetadata(t *testing.T) {
	const target = 60000
	res := cmdCompress(testJPEGWithMetadata(t, 800, 600, 1), "default", "medium", target, true, "")
	if res.Error != "" || res.OutputPath == "" {
		t.Fatalf("target run failed: %+v", res)
	}
	if res.CompressedSize > target {
		t.Fatalf("target exceeded: %d > %d", res.CompressedSize, target)
	}
	if segs := metaOf(t, res.OutputPath); len(segs) != 2 {
		t.Fatalf("metadata dropped to fit budget: %d segments", len(segs))
	}
}

func TestTargetTooSmallReportsNoteWithoutCorrupting(t *testing.T) {
	res := cmdCompress(testJPEGWithMetadata(t, 400, 300, 1), "default", "medium", 700, true, "")
	if res.Error != "" || res.OutputPath == "" {
		t.Fatalf("tiny-target run failed: %+v", res)
	}
	if res.Note == "" {
		t.Fatal("unreachable target must be reported, not silently claimed")
	}
	if segs := metaOf(t, res.OutputPath); len(segs) != 2 {
		t.Fatalf("metadata lost on fallback: %d segments", len(segs))
	}
}

func TestMetadataReaderToleratesBrokenInput(t *testing.T) {
	for _, data := range [][]byte{
		nil,
		{0xFF, 0xD8, 0xFF, 0xE1, 0xFF, 0xFF},
		{0xFF, 0xD8, 0xFF, 0xE1, 0x00, 0x08, 'E', 'x'},
	} {
		segs := readJPEGMetadata(data)
		if _, err := injectJPEGMetadata(data, segs); err != nil && len(segs) > 0 {
			t.Fatalf("injection failed on parsed segments: %v", err)
		}
	}
	if _, err := injectJPEGMetadata([]byte{0x00, 0x01}, []jpegSegment{{marker: markerAPP1}}); err == nil {
		t.Fatal("non-JPEG input must be rejected")
	}
}
