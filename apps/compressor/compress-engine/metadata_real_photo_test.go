package main

// 阶段 333 未做项 1 的收口：真实带 GPS 的手机原图端到端回归。
//
// 为什么不上样本文件：仓库是公开的，而本机能拿到的 GPS 照片是营业执照这类
// 带真实主体信息的文件。样本走环境变量 `RCV_REAL_PHOTO`，不进行版本库；
// 没有样本时跳过（不是通过），避免「没人跑过却显示全绿」。
//
// 覆盖的是构造样本覆盖不到的那一层：真实 JPEG 的段序、真实 EXIF 段长度、
// 真实缩放路径——压缩引擎对它们的假设一旦错位，只有原图能暴露。

import (
	"encoding/binary"
	"os"
	"path/filepath"
	"testing"
)

// ifd0Tags 读 APP1 payload 的 IFD0：tag → 首个值，附带 Orientation。
// 只做必要的越界检查——样本坏了就让测试失败，不静默降级。
func ifd0Tags(t *testing.T, app1 []byte) (map[uint16]uint16, int) {
	t.Helper()
	if len(app1) < 8 || string(app1[:6]) != exifHeader {
		t.Fatalf("APP1 payload is not EXIF (len %d)", len(app1))
	}
	body := app1[6:]
	if len(body) < 8 {
		t.Fatalf("APP1 too short for a TIFF header: %d bytes", len(body))
	}
	var order binary.ByteOrder
	switch {
	case body[0] == 'M' && body[1] == 'M':
		order = binary.BigEndian
	case body[0] == 'I' && body[1] == 'I':
		order = binary.LittleEndian
	default:
		t.Fatalf("unknown TIFF byte order %q", body[:2])
	}
	ifd0 := int(order.Uint32(body[4:8]))
	if ifd0+2 > len(body) {
		t.Fatalf("IFD0 offset %d outside APP1 (%d bytes)", ifd0, len(body))
	}
	n := int(order.Uint16(body[ifd0 : ifd0+2]))
	tags := make(map[uint16]uint16, n)
	orientation := -1
	for k := 0; k < n; k++ {
		e := ifd0 + 2 + k*12
		if e+12 > len(body) {
			t.Fatalf("IFD0 entry %d runs past APP1", k)
		}
		tag := order.Uint16(body[e : e+2])
		val := order.Uint16(body[e+8 : e+10])
		tags[tag] = val
		if tag == 0x0112 {
			orientation = int(val)
		}
	}
	return tags, orientation
}

// TestRealPhotoWithGPSRoundTrip 是「保留 / 剥离」两条路径对真实原图的检验：
// 保留时 GPS IFD 必须还在、缩放后 Orientation 必须归 1；剥离时一个字都不能留。
func TestRealPhotoWithGPSRoundTrip(t *testing.T) {
	src := os.Getenv("RCV_REAL_PHOTO")
	if src == "" {
		t.Skip("set RCV_REAL_PHOTO to a real GPS-tagged JPEG (not committed)")
	}
	data, err := os.ReadFile(src)
	if err != nil {
		t.Fatalf("read sample: %v", err)
	}
	tagsIn, _ := ifd0Tags(t, findAPP1(readJPEGMetadata(data)))
	if _, ok := tagsIn[0x8825]; !ok {
		t.Fatalf("%s carries no GPS IFD; it cannot exercise this path", src)
	}

	for _, keep := range []bool{true, false} {
		dir := t.TempDir()
		in := filepath.Join(dir, "photo.jpg")
		if err := os.WriteFile(in, data, 0o644); err != nil {
			t.Fatalf("stage sample: %v", err)
		}
		res := cmdCompress(in, "web", "medium", 0, keep, "")
		if res.Error != "" {
			t.Fatalf("keep=%v: compress failed: %s", keep, res.Error)
		}
		if res.OutputPath == "" {
			t.Skipf("keep=%v: engine reported the file already optimal; nothing to inspect", keep)
		}
		out, err := os.ReadFile(res.OutputPath)
		if err != nil {
			t.Fatalf("read output: %v", err)
		}
		app1 := findAPP1(readJPEGMetadata(out))

		if !keep {
			if app1 != nil {
				t.Fatalf("stripped output still carries %d bytes of EXIF", len(app1))
			}
			if res.CompressedSize >= res.OriginalSize {
				t.Fatalf("strip path did not shrink: %d → %d", res.OriginalSize, res.CompressedSize)
			}
			continue
		}

		if app1 == nil {
			t.Fatal("kept output lost its EXIF segment")
		}
		outs, orientation := ifd0Tags(t, app1)
		if _, ok := outs[0x8825]; !ok {
			t.Fatal("kept output lost the GPS IFD — the data the switch promises to keep")
		}
		if orientation != 1 {
			t.Fatalf("resized output reports orientation %d; pixels are already turned, so it must be 1", orientation)
		}
	}
}
