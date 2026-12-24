# Makes the Word, Excel and PowerPoint samples with the Office on this PC. Usage: make-office.ps1 <folder>
param([Parameter(Mandatory)][string]$o)
$e = -join ([char[]](0x0986, 0x09AE, 0x09BE, 0x09B0, 0x20, 0x09B8, 0x09CB, 0x09A8, 0x09BE, 0x09B0))
$w = New-Object -ComObject Word.Application; $w.DisplayAlerts = 0
$d = $w.Documents.Add(); $s = $w.Selection
$s.Style = 'Heading 1'; $s.TypeText('Report heading'); $s.TypeParagraph(); $s.Style = 'Normal'
$s.TypeText('First paragraph with '); $s.Font.Bold = 1; $s.TypeText('bold words'); $s.Font.Bold = 0; $s.TypeText(" and Bengali $e."); $s.TypeParagraph()
$t = $d.Tables.Add($s.Range, 2, 2); $t.Borders.Enable = 1; $t.Cell(1, 1).Range.Text = 'cell A1'; $t.Cell(1, 2).Range.Text = 'cell B1'; $t.Cell(2, 1).Range.Text = '42'; $t.Cell(2, 2).Range.Text = 'last cell'
$s.EndKey(6) | Out-Null; $s.TypeParagraph(); $s.InsertBreak(7); $s.TypeText('Second page text'); $s.TypeParagraph()
$d.Hyperlinks.Add($s.Range, 'https://example.com/', '', '', 'a link') | Out-Null
foreach ($f in @(@('report.docx', 16), @('old.doc', 0), @('rich.rtf', 6), @('libre.odt', 23))) { $d.SaveAs2("$o\$($f[0])", $f[1]) }
$d.Close(0); $w.Quit()
$x = New-Object -ComObject Excel.Application; $x.DisplayAlerts = $false
$b = $x.Workbooks.Add(); $s = $b.Worksheets.Item(1); $s.Name = 'Marks'
$s.Range('A1:C1').Merge(); $s.Range('A1').Value2 = 'Merged title'; $s.Range('A2').Value2 = 'Name'; $s.Range('B2').Value2 = 'Score'; $s.Range('C2').Value2 = 'Date'
$s.Range('A3:A5002').Formula = '="Student "&ROW()-2'; $s.Range('B3:B5002').Formula = '=ROW()*1.5'; $s.Range('B3:B5002').NumberFormat = '0.00'; $s.Range('C3').Value2 = 46380; $s.Range('C3').NumberFormat = 'dd-mmm-yyyy'; $s.Range('A3').Value2 = $e
$n = $b.Worksheets.Add([Type]::Missing, $s); $n.Name = 'Second'; $n.Range('B2').Value2 = 'on the second sheet'; $s.Activate()
foreach ($f in @(@('table.xlsx', 51), @('table.xls', 56), @('table.xlsb', 50), @('table.ods', 60))) { $b.SaveAs("$o\$($f[0])", $f[1]) }
$b.Close($false); $x.Quit()
$p = New-Object -ComObject PowerPoint.Application; $d = $p.Presentations.Add(0)
$a = $d.Slides.Add(1, 1); $a.Shapes(1).TextFrame.TextRange.Text = 'Deck title'; $a.Shapes(2).TextFrame.TextRange.Text = "Subtitle $e"
$b = $d.Slides.Add(2, 2); $b.Shapes(1).TextFrame.TextRange.Text = 'Second slide'; $b.Shapes(2).TextFrame.TextRange.Text = "Point one`rPoint two"
$d.SaveAs("$o\deck.pptx", 24); $d.SaveAs("$o\olddeck.ppt", 1); $d.SaveAs("$o\libre.odp", 35); $d.Close(); $p.Quit()
