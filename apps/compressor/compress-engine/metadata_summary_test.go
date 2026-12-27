package main

import (
	"encoding/binary"
	"testing"
)

func summaryTestEXIF() []byte {
	b := append([]byte(nil), []byte(exifHeader)...)
	b = append(b, 'I', 'I')
	var u16 [2]byte
	var u32 [4]byte
	binary.LittleEndian.PutUint16(u16[:], 42)
	b = append(b, u16[:]...)
	binary.LittleEndian.PutUint32(u32[:], 8)
	b = append(b, u32[:]...)

	// IFD0 at offset 8: Make(ASCII), DateTime, Software, GPS pointer, Exif pointer.
	ifd0 := 8
	ifd0Size := 2 + 5*12 + 4
	exifIFD := ifd0 + ifd0Size
	exifSize := 2 + 1*12 + 4
	gpsIFD := exifIFD + exifSize
	dataOff := gpsIFD + 2 + 1*12 + 4

	u16[0], u16[1] = 5, 0
	b = append(b, u16[0], u16[1])
	entry := func(tag, typ uint16, count, value uint32) {
		var buf [12]byte
		binary.LittleEndian.PutUint16(buf[0:2], tag)
		binary.LittleEndian.PutUint16(buf[2:4], typ)
		binary.LittleEndian.PutUint32(buf[4:8], count)
		binary.LittleEndian.PutUint32(buf[8:12], value)
		b = append(b, buf[:]...)
	}
	entry(0x010F, 2, 6, uint32(dataOff)) // Make -> Camera
	entry(0x0132, 2, 20, uint32(dataOff))
	entry(0x0131, 2, 4, uint32(dataOff))
	entry(0x8825, 4, 1, uint32(gpsIFD))
	entry(0x8769, 4, 1, uint32(exifIFD))
	binary.LittleEndian.PutUint32(u32[:], 0)
	b = append(b, u32[:]...)
	// ExifIFD: DateTimeOriginal
	u16[0], u16[1] = 1, 0
	b = append(b, u16[0], u16[1])
	entry(0x9003, 2, 20, uint32(dataOff))
	binary.LittleEndian.PutUint32(u32[:], 0)
	b = append(b, u32[:]...)
	// GPS IFD: one dummy tag
	u16[0], u16[1] = 1, 0
	b = append(b, u16[0], u16[1])
	entry(0x0001, 2, 2, 0)
	binary.LittleEndian.PutUint32(u32[:], 0)
	b = append(b, u32[:]...)
	// data area
	b = append(b, []byte("Canon\x00")...)
	b = append(b, []byte("2026:01:02 03:04:05\x00")...)
	b = append(b, []byte("App\x00")...)
	return b
}

func TestSummarizeJFIFMetadataIsPathFree(t *testing.T) {
	payload := testEXIFPayload(6, true)
	if got := summarizeExif(payload); len(got) != 0 {
		t.Fatalf("orientation-only EXIF should produce no summary, got %v", got)
	}
	full := make([]byte, 0, len(summaryTestEXIF()))
	// testEXIFPayload has no summary tags; build a minimal payload with the same header
	full = append(full, summaryTestEXIF()...)
	got := summarizeExif(full)
	want := []string{"GPS", "Camera", "Taken Date", "Software"}
	if len(got) != len(want) {
		t.Fatalf("summary = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("summary = %v, want %v", got, want)
		}
	}
	for _, label := range got {
		if label == "" || containsPathLike(label) {
			t.Fatalf("unsafe summary label %q", label)
		}
	}
}

func containsPathLike(s string) bool {
	for _, r := range s {
		if r == '/' || r == '\\' {
			return true
		}
	}
	return false
}
