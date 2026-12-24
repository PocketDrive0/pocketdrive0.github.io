import numpy as np, fitz, io, os
from PIL import Image, ImageDraw, ImageFont
rng = np.random.default_rng(3)
def scene(w, h, seed, label):
    r = np.random.default_rng(seed); y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    a, b, c = r.uniform(40, 200, 3), r.uniform(-90, 90, 3), r.uniform(-90, 90, 3)
    img = np.stack([a[i] + b[i] * x / w + c[i] * np.sin(y / h * 3 + i) for i in range(3)], -1)
    img = np.clip(img + r.normal(0, 7, (h, w, 1)), 0, 255).astype(np.uint8)
    im = Image.fromarray(img); d = ImageDraw.Draw(im); f = ImageFont.truetype('arial.ttf', h // 4)
    d.ellipse([w * .55, h * .1, w * .85, h * .1 + w * .3], fill=(250, 230, 120)); d.text((w * .06, h * .6), label, fill='white', font=f)
    return im
# photos like a phone makes: 12 megapixels, one of them turned by its EXIF mark
for i in range(4):
    im = scene(4032, 3024, i, f'P{i + 1}'); ex = Image.Exif()
    if i == 1: ex[0x0112] = 6
    ex[0x010e] = 'EXIFSECRETqzx7'
    im.save(f'album/photo{i + 1}.jpg', quality=92, exif=ex)
im = scene(900, 600, 9, 'png').convert('RGBA'); im.putalpha(Image.fromarray((np.mgrid[0:600, 0:900][1] * 255 // 900).astype(np.uint8))); im.save('album/transparent.png')
scene(1200, 800, 10, 'webp').save('album/web.webp'); [scene(300, 200, s, str(s)) for s in ()]
fr = [scene(300, 200, s, str(s)) for s in range(4)]; fr[0].save('album/moving.gif', save_all=True, append_images=fr[1:], duration=200, loop=0)
open('album/drawing.svg', 'w').write('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><script>document.title="SVGRAN";fetch("https://example.com/")</script><rect width="400" height="300" fill="#285"/><circle cx="200" cy="150" r="90" fill="#fd6"/></svg>')
open('album/broken.jpg', 'wb').write(rng.bytes(50000)); open('album/iphone.heic', 'wb').write(rng.bytes(50000))
for i in range(80): scene(1600, 1200, 100 + i, str(i)).save(f'many/img{i:03}.jpg', quality=85)
# PDF: 60 pages of text and pictures, about 30 MB; then a locked one and one in Bengali
doc = fitz.open()
for p in range(60):
    pg = doc.new_page(); b = io.BytesIO(); scene(1500, 1000, p, f'{p + 1}').save(b, 'JPEG', quality=95)
    pg.insert_text((60, 70), f'Page {p + 1}', fontsize=26); pg.insert_image(fitz.Rect(60, 100, 535, 417), stream=b.getvalue())
    for k in range(14): pg.insert_text((60, 460 + k * 22), f'Line {k} of page {p + 1}. The quick brown fox jumps over the lazy dog.', fontsize=12)
    if p == 41: pg.insert_text((60, 790), 'needleword appears only here', fontsize=12)
pg = doc[0]; pg.insert_link({'kind': fitz.LINK_GOTO, 'from': fitz.Rect(60, 40, 200, 80), 'page': 9, 'to': fitz.Point(0, 0)}); pg.insert_link({'kind': fitz.LINK_URI, 'from': fitz.Rect(300, 40, 500, 80), 'uri': 'https://example.com/'})
doc.save('long.pdf'); print('long.pdf', os.path.getsize('long.pdf') / 1e6)
d2 = fitz.open(); d2.new_page().insert_text((60, 90), 'secret inside', fontsize=30); d2.save('locked.pdf', encryption=fitz.PDF_ENCRYPT_AES_256, user_pw='abc123', owner_pw='zzz')
d3 = fitz.open(); g = d3.new_page(); g.insert_htmlbox(fitz.Rect(50, 50, 545, 400), '<h1>আমার সোনার বাংলা</h1><p style="font-size:20px">আমি তোমায় ভালোবাসি। ক্ষেত্র, জ্ঞান, বিশ্ববিদ্যালয়।</p>'); d3.save('bangla.pdf')
open('notpdf.pdf', 'wb').write(rng.bytes(30000))
def t(s): return f'{s // 3600:02}:{s // 60 % 60:02}:{s % 60:02},000'
for n in ('long', 'clip'): open(f'{n}.srt', 'w', encoding='utf-8').write('\n\n'.join(f'{i + 1}\n{t(i * 4)} --> {t(i * 4 + 4)}\nবাংলা subtitle {i}' for i in range(50)))
