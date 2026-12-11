package main

// 阶段 333 补强：真实 EXIF 结构的往返回归。
// 本机不装 Go（环境铁律），由 CI 的 Checks 工作流执行。
//
// 为什么用构造样本而不是手机原图：仓库内没有图片，个人目录里的 jpg 全是
// 身份证 / 营业执照 / 二维码（敏感个人信息，不进测试仓）。这里按 EXIF 2.3
// 手工构造完整 IFD 链，覆盖真实手机照片才会出现的结构：
// IFD0(Orientation) + ExifIFD(DateTimeOriginal/MakerNote) +
// GPSIFD(RATIONAL 经纬度) + IFD1(JPEG 缩略图) + 多段 ICC_PROFILE chunk。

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

type tiffBuilder struct {
	b        []byte
	tiffBase int // TIFF 头起点，所有 offset 相对它
}

func newTIFFBuilder() *tiffBuilder {
	t := &tiffBuilder{}
	t.bytes([]byte(exifHeader))
	t.tiffBase = len(t.b)
	t.bytes([]byte("MM")) // big endian
	t.u16(42)             // TIFF magic
	t.u32(8)              // IFD0 相对 TIFF 头的偏移
	return t
}

func (t *tiffBuilder) u16(v uint16) int {
	o := len(t.b)
	t.b = append(t.b, 0, 0)
	binary.BigEndian.PutUint16(t.b[o:], v)
	return o
}

func (t *tiffBuilder) u32(v uint32) int {
	o := len(t.b)
	t.b = append(t.b, 0, 0, 0, 0)
	binary.BigEndian.PutUint32(t.b[o:], v)
	return o
}

func (t *tiffBuilder) bytes(bs []byte) int {
	o := len(t.b)
	t.b = append(t.b, bs...)
	return o
}

// entry 写一个 12 字节 IFD entry，返回 value/offset 槽的绝对下标。
func (t *tiffBuilder) entry(tag, typ uint16, count uint32) int {
	t.u16(tag)
	t.u16(typ)
	t.u32(count)
	return t.u32(0)
}

func (t *tiffBuilder) patch32(slot int, v uint32) {
	binary.BigEndian.PutUint32(t.b[slot:], v)
}

func (t *tiffBuilder) off() uint32 {
	return uint32(len(t.b) - t.tiffBase)
}

// testRealisticEXIFPayload 返回完整的 APP1 payload（含 Exif 头），
// 以及 Orientation 值的绝对下标（供断言精确定位被改的字节）。
func testRealisticEXIFPayload(t *testing.T, orientation uint16) ([]byte, int) {
	t.Helper()
	tb := newTIFFBuilder()

	// IFD0：4 entries
	tb.u16(4)
	oOrient := tb.entry(0x0112, 3, 1) // Orientation, SHORT
	binary.BigEndian.PutUint16(tb.b[oOrient:], orientation)
	oExifPtr := tb.entry(0x8769, 4, 1) // ExifIFD pointer
	oGPSPtr := tb.entry(0x8825, 4, 1)  // GPSIFD pointer
	oNext0 := tb.u32(0)                // next IFD -> IFD1（缩略图）

	// ExifIFD：DateTimeOriginal + MakerNote
	exifOff := tb.off()
	tb.patch32(oExifPtr, exifOff)
	tb.u16(2)
	oDate := tb.entry(0x9003, 2, 20)  // ASCII, "2026:12:06 22:13:38\0"
	oMaker := tb.entry(0x927C, 7, 64) // MakerNote UNDEFINED
	tb.u32(0)                         // ExifIFD next
	tb.patch32(oDate, tb.off())
	tb.bytes([]byte("2026:12:06 22:13:38\x00"))
	tb.patch32(oMaker, tb.off())
	maker := bytes.Repeat([]byte{0xA5}, 64)
	tb.bytes(maker)

	// GPSIFD：North / 三段 RATIONAL 纬度（真实照片的典型结构）
	gpsOff := tb.off()
	tb.patch32(oGPSPtr, gpsOff)
	tb.u16(2)
	oLatRef := tb.entry(0x0001, 2, 2) // GPSLatitudeRef ASCII "N\0"
	tb.b[oLatRef] = 'N'
	tb.b[oLatRef+1] = 0
	oLat := tb.entry(0x0002, 5, 3) // GPSLatitude RATIONAL × 3
	tb.u32(0)                      // GPSIFD next
	tb.patch32(oLat, tb.off())
	for _, pair := range [][2]uint32{{30, 1}, {35, 1}, {123456, 1000}} {
		tb.u32(pair[0])
		tb.u32(pair[1])
	}

	// IFD1：缩略图。压缩后缩略图仍是旧方向，这是保留元数据的已知边界，
	// 测试里验证它原样保留（我们只碰 IFD0 的 Orientation）。
	tb.patch32(oNext0, tb.off())
	tb.u16(3)
	oComp := tb.entry(0x0103, 3, 1) // Compression = 6 (JPEG)
	binary.BigEndian.PutUint16(tb.b[oComp:], 6)
	oThumbOff := tb.entry(0x0201, 4, 1)
	oThumbLen := tb.entry(0x0202, 4, 1)
	tb.u32(0) // IFD1 next

	var thumb bytes.Buffer
	small := image.NewRGBA(image.Rect(0, 0, 16, 16))
	for y := 0; y < 16; y++ {
		for x := 0; x < 16; x++ {
			small.Set(x, y, color.RGBA{uint8(x * 16), uint8(y * 16), 128, 255})
		}
	}
	if err := jpeg.Encode(&thumb, small, &jpeg.Options{Quality: 60}); err != nil {
		t.Fatal(err)
	}
	tb.patch32(oThumbOff, tb.off())
	tb.bytes(thumb.Bytes())
	tb.patch32(oThumbLen, uint32(thumb.Len()))

	return tb.b, oOrient
}

// testICCChunks 返回 n 段标准 ICC APP2 payload：
// "ICC_PROFILE\0" + 段序号(1) + 总段数(1) + 数据。
func testICCChunks(n int) []jpegSegment {
	out := make([]jpegSegment, 0, n)
	for i := 1; i <= n; i++ {
		p := append([]byte(iccHeader), byte(i), byte(n))
		p = append(p, bytes.Repeat([]byte{byte(0x40 + i)}, 300)...)
		out = append(out, jpegSegment{marker: markerAPP2, payload: p})
	}
	return out
}

func testJPEGWithRealisticMetadata(t *testing.T, w, h int, orientation uint16) (string, []jpegSegment) {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.RGBA{uint8((x*37 + y*91) % 256), uint8((x*11 + y*29) % 256), uint8((x*y) % 256), 255})
		}
	}
	var base bytes.Buffer
	if err := jpeg.Encode(&base, img, &jpeg.Options{Quality: 95}); err != nil {
		t.Fatal(err)
	}
	exifPayload, _ := testRealisticEXIFPayload(t, orientation)
	segs := append([]jpegSegment{{marker: markerAPP1, payload: exifPayload}}, testICCChunks(3)...)
	withMeta, err := injectJPEGMetadata(base.Bytes(), segs)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "realistic.jpg")
	if err := os.WriteFile(path, withMeta, 0644); err != nil {
		t.Fatal(err)
	}
	return path, segs
}

func findAPP1(segs []jpegSegment) []byte {
	for _, s := range segs {
		if s.marker == markerAPP1 {
			return s.payload
		}
	}
	return nil
}

// 缩放时只有 IFD0 的 Orientation 从 6 归 1；ExifIFD / GPSIFD / IFD1 缩略图 /
// 三段 ICC 必须逐字节保留。这是「保留元数据」最容易做错的地方：
// 直接对整段做字符串替换会连 GPS 和缩略图一起改坏。
func TestRealisticEXIFResizeRoundTrip(t *testing.T) {
	src, want := testJPEGWithRealisticMetadata(t, 2400, 1600, 6)
	res := cmdCompress(src, "web", "medium", 0, true, "") // web = 1920px 上限，必然缩放
	if res.Error != "" || res.OutputPath == "" {
		t.Fatalf("compress failed: %+v", res)
	}

	got := metaOf(t, res.OutputPath)
	if len(got) != len(want) {
		t.Fatalf("segment count changed: got %d, want %d", len(got), len(want))
	}

	// Orientation 6 -> 1
	payload := findAPP1(got)
	if payload == nil {
		t.Fatal("APP1 lost after resize")
	}
	if v, ok := payloadOrientation(payload); !ok || v != 1 {
		t.Fatalf("orientation after resize = %d (found=%v), want 1", v, ok)
	}

	// 其余 EXIF 结构逐字节不变：把 want 的 Orientation 也归一后直接比对。
	wantPayload := append([]byte(nil), findAPP1(want)...)
	if segs := resetOrientation([]jpegSegment{{marker: markerAPP1, payload: wantPayload}}); len(segs) == 1 {
		wantPayload = segs[0].payload
	}
	if !bytes.Equal(payload, wantPayload) {
		t.Fatal("EXIF changed beyond IFD0 Orientation (ExifIFD/GPS/thumbnail corrupted?)")
	}

	// ICC 三段序号与数据完整
	for i, s := range got {
		if s.marker != markerAPP2 {
			continue
		}
		w := testICCChunks(3)[i-1] // 第 0 段是 APP1
		if !bytes.Equal(s.payload, w.payload) {
			t.Fatalf("ICC chunk %d changed", i)
		}
	}
}

// 不缩放时 Orientation 必须保持 6 —— 像素没转，不能谎报已转正。
func TestRealisticEXIFKeepsOrientationWithoutResize(t *testing.T) {
	src, _ := testJPEGWithRealisticMetadata(t, 800, 600, 6)
	res := cmdCompress(src, "default", "medium", 0, true, "") // default 不缩放
	if res.Error != "" || res.OutputPath == "" {
		t.Fatalf("compress failed: %+v", res)
	}
	if v, ok := payloadOrientation(findAPP1(metaOf(t, res.OutputPath))); !ok || v != 6 {
		t.Fatalf("orientation without resize = %d (found=%v), want 6", v, ok)
	}
}

// 截断 APP0 输入不能 panic（metadata.go 的边界修复）；同时验证
// 内容超 65533 的段会被跳过而不是写坏 JPEG 长度字段。
func TestInjectJPEGMetadataTruncatedAndOversized(t *testing.T) {
	segs := []jpegSegment{{marker: markerAPP1, payload: []byte(exifHeader)}}
	for _, data := range [][]byte{
		{0xFF, 0xD8, 0xFF, 0xE0},             // APP0 标记但长度字段缺失
		{0xFF, 0xD8, 0xFF, 0xE0, 0x00},       // 长度字段只有 1 字节
		{0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10}, // 长度声明 16，实际不足
		{0xFF, 0xD8, 0xFF, 0xE1, 0xFF, 0xFF},
	} {
		out, err := injectJPEGMetadata(data, segs)
		if err != nil {
			// 合法拒绝也可以，只要不是 panic。
			continue
		}
		if len(out) == 0 {
			t.Fatal("injection returned empty output without error")
		}
	}

	over := jpegSegment{marker: markerAPP2, payload: bytes.Repeat([]byte{0x7A}, 65534)}
	out, err := injectJPEGMetadata([]byte{0xFF, 0xD8, 0xFF, 0xD9}, []jpegSegment{over})
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(out, over.payload) {
		t.Fatal("oversized segment must be skipped, not written with wrapped length")
	}
}
