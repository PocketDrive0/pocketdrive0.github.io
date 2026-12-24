import av, numpy as np, sys
from fractions import Fraction
# a longer, calmer film: 180 s, 720p, the second is written into the picture as brightness of four squares
name, secs = sys.argv[1], int(sys.argv[2]); c = av.open(name, 'w'); v = c.add_stream('libx264', rate=24); v.width, v.height, v.pix_fmt = 1280, 720, 'yuv420p'; v.bit_rate = 2_500_000; v.gop_size = 48; v.options = {'preset': 'ultrafast'}
a = c.add_stream('aac', rate=48000); a.layout = 'stereo'; ap = 0
yy, xx = np.mgrid[0:720, 0:1280]; noise = np.random.default_rng(1).integers(-9, 9, (8, 720, 1280))
for i in range(secs * 24):
    y = np.clip(90 + 50 * np.sin((xx + i * 6) / 170) + noise[i % 8], 16, 235).astype(np.uint8); n = i // 24
    for k in range(8): y[40:120, 40 + k * 100:120 + k * 100] = 235 if n >> k & 1 else 16
    img = np.concatenate([y, np.full((360, 1280), 118 + (i // 48) % 20, np.uint8)]); f = av.VideoFrame.from_ndarray(img, format='yuv420p'); f.pts = i; f.time_base = Fraction(1, 24)
    for p in v.encode(f): c.mux(p)
    while ap < (i + 1) * 2000:
        s = (0.1 * np.sin(2 * np.pi * 330 * (np.arange(1024) + ap) / 48000)).astype(np.float32); af = av.AudioFrame.from_ndarray(np.stack([s, s]), format='fltp', layout='stereo'); af.sample_rate = 48000; af.pts = ap; af.time_base = Fraction(1, 48000); ap += 1024
        for p in a.encode(af): c.mux(p)
for s in (v, a):
    for p in s.encode(): c.mux(p)
c.close()
