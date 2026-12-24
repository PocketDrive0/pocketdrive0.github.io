import sys, io, os, json, zipfile, tarfile, gzip, base64; sys.path.insert(0, sys.argv[1])
from PIL import Image, ImageDraw
import numpy as np, pillow_heif, py7zr
def pic(w, h, c):
    im = Image.fromarray((np.mgrid[0:h, 0:w][1] * 255 // w).astype(np.uint8)).convert('RGB'); d = ImageDraw.Draw(im); d.rectangle([w // 4, h // 4, w // 2, h // 2], fill=c); return im
pillow_heif.register_heif_opener(); pic(4032, 3024, (230, 40, 40)).save('iphone.heic', quality=80)
pic(900, 700, (40, 200, 40)).save('scan.tif', compression='tiff_lzw')
b = io.BytesIO(); pic(300, 200, (0, 90, 250)).save(b, 'PNG'); png = b.getvalue()
open('readme.md', 'w', encoding='utf8').write('# Title\n\nSome **bold** text, আমার বাংলা.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```python\ndef f(x):\n    return x + 1\n```\n\n<script>document.title="MDRAN"</script><img src=x onerror="document.title=\'MDRAN\'">\n\n[bad](javascript:alert(1)) [good](https://example.com)\n')
json.dump({'cells': [{'cell_type': 'markdown', 'source': ['# Notebook title\n']}, {'cell_type': 'code', 'execution_count': 3, 'source': ['import numpy as np\n', 'print(1)'], 'outputs': [{'output_type': 'stream', 'name': 'stdout', 'text': ['printed line\n']}, {'output_type': 'display_data', 'data': {'image/png': base64.b64encode(png).decode()}}, {'output_type': 'execute_result', 'data': {'text/html': ['<table><tr><td>frame cell</td></tr></table><script>document.title="NBRAN"</script>'], 'text/plain': ['x']}}, {'output_type': 'error', 'traceback': ['\x1b[0;31mValueError\x1b[0m: wrong']}]}], 'metadata': {'language_info': {'name': 'python'}}, 'nbformat': 4}, open('work.ipynb', 'w'))
open('prog.py', 'w').write('# comment\nimport os\n\ndef main(n: int) -> str:\n    return "text" * n\n')
open('notes.txt', 'w', encoding='utf-16').write('UTF-16 text আমার\n' * 5); open('strange.xyz', 'w').write('plain words in an unknown file\n'); open('unknown.bin', 'wb').write(np.random.default_rng(1).bytes(5000))
open('big.log', 'w').write('\n'.join(f'{i} log line' for i in range(300000))); open('data.csv', 'w', encoding='utf8').write('id,name,value\n007,"Rahim, Karim",1.50\n008,আমার,=1+1\n')
def book(n):
    z = zipfile.ZipFile(n, 'w', zipfile.ZIP_DEFLATED); z.writestr('mimetype', 'application/epub+zip', zipfile.ZIP_STORED)
    z.writestr('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/c.opf"/></rootfiles></container>')
    z.writestr('OEBPS/c.opf', '<package xmlns="http://www.idpf.org/2007/opf"><manifest><item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/><item id="a" href="text/one.xhtml" media-type="application/xhtml+xml"/><item id="b" href="text/two%20b.xhtml" media-type="application/xhtml+xml"/><item id="i" href="img/p.png" media-type="image/png"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>')
    z.writestr('OEBPS/nav.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml"><body><nav><ol><li><a href="text/one.xhtml">Beginning</a></li><li><a href="text/two%20b.xhtml#x">The end</a></li></ol></nav></body></html>')
    z.writestr('OEBPS/text/one.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Chapter one</h1><p>It was a dark night.</p><img src="../img/p.png"/><script>document.title="EPRAN"</script></body></html>'); z.writestr('OEBPS/text/two b.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Chapter two</h1><p>The last words.</p></body></html>'); z.writestr('OEBPS/img/p.png', png); z.close()
book('novel.epub')
IN = [('docs/readme.md', open('readme.md', 'rb').read()), ('docs/report.docx', open('report.docx', 'rb').read()), ('p.png', png), ('বাংলা/নোট.txt', 'ভেতরের লেখা'.encode()), ('table.csv', b'a,b\n1,2\n')]
with zipfile.ZipFile('pack.zip', 'w', zipfile.ZIP_DEFLATED) as z: [z.writestr(n, d) for n, d in IN]
with py7zr.SevenZipFile('pack.7z', 'w') as z: [z.writef(io.BytesIO(d), n) for n, d in IN]
with py7zr.SevenZipFile('locked.7z', 'w', password='abc123') as z: z.writef(io.BytesIO(b'secret words'), 'secret.txt')
import pyzipper
with pyzipper.AESZipFile('locked.zip', 'w', compression=pyzipper.ZIP_DEFLATED, encryption=pyzipper.WZ_AES) as z: z.setpassword(b'abc123'); z.writestr('secret.txt', b'secret words')
with tarfile.open('pack.tar.gz', 'w:gz') as t:
    for n, d in IN: i = tarfile.TarInfo(n); i.size = len(d); t.addfile(i, io.BytesIO(d))
gzip.open('single.txt.gz', 'wb').write(b'one compressed text\n'); open('broken.zip', 'wb').write(b'PK\x03\x04' + bytes(500)); open('broken.docx', 'wb').write(b'PK\x03\x04' + bytes(500))
