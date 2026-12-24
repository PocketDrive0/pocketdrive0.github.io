import sys, av, numpy as np
from fractions import Fraction
name, codec, w, h, mbps, secs = sys.argv[1], sys.argv[2], *map(int, sys.argv[3:7])
rng = np.random.default_rng(1); fps = 30
# a textured scene plus sensor-like noise, moving like a hand-held camera
base = rng.integers(0, 255, (h // 8 + 40, w // 8 + 80), np.uint8).repeat(8, 0).repeat(8, 1)
noise = [rng.integers(-26, 26, (h, w), np.int16) for _ in range(6)]
c = av.open(name, 'w')
v = c.add_stream(codec, rate=fps); v.width, v.height, v.pix_fmt = w, h, 'yuv420p'
v.bit_rate = mbps * 1_000_000; v.gop_size = fps; v.thread_count = 4
b = f'{mbps}M'
v.options = {'preset': 'ultrafast', 'maxrate': b, 'minrate': b, 'bufsize': b} if codec == 'libx264' else {'preset': 'ultrafast', 'x265-params': f'log-level=none:keyint=30:vbv-maxrate={mbps}000:vbv-bufsize={mbps}000', 'tag': 'hvc1'}
if codec == 'libx265': v.codec_context.codec_tag = 'hvc1'
a = c.add_stream('aac', rate=48000); a.layout = 'stereo'; ap = 0
uv = np.full((h // 2, w), 128, np.uint8)
pool = []
for i in range(24):
    x = int(150 + 140 * np.sin(i / 4)); y = int(80 + 70 * np.sin(i / 3))
    img = np.clip(base[y:y+h, x:x+w].astype(np.int16) // 2 + 60 + noise[i % 6], 16, 235).astype(np.uint8)
    pool.append(np.concatenate([img, uv]))
for i in range(secs * fps):
    f = av.VideoFrame.from_ndarray(pool[i % 24], format='yuv420p'); f.pts = i; f.time_base = Fraction(1, fps)
    for p in v.encode(f): c.mux(p)
    while ap < (i + 1) * 48000 // fps:
        t = (np.arange(1024) + ap) / 48000; s = (0.1 * np.sin(2 * np.pi * 440 * t)).astype(np.float32)
        af = av.AudioFrame.from_ndarray(np.stack([s, s]), format='fltp', layout='stereo'); af.sample_rate = 48000; af.pts = ap; af.time_base = Fraction(1, 48000); ap += 1024
        for p in a.encode(af): c.mux(p)
for s in (v, a):
    for p in s.encode(): c.mux(p)
c.close()
import os; print(name, round(os.path.getsize(name) / 1e6, 1), 'MB', round(os.path.getsize(name) * 8 / secs / 1e6, 1), 'Mbps', secs, 's')
