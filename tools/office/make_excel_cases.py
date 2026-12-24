"""Writes the workbooks in test/excel/cases and reference.json, the text LibreOffice shows for them.

LibreOffice also stores the results of the formulas, as Excel does. The last workbook is written
without them on purpose. Needs openpyxl, Pillow, pymupdf and LibreOffice (soffice).

    python tools/office/make_excel_cases.py
"""
import json
import shutil
import subprocess
import tempfile
from pathlib import Path

import pymupdf
from PIL import Image, ImageDraw

TESTS = Path(__file__).parents[2] / "test/excel"
WORK = Path(tempfile.mkdtemp())
im=Image.new('RGB',(600,300),(30,120,140)); d=ImageDraw.Draw(im); d.ellipse((60,40,260,240),fill=(240,180,60)); d.rectangle((320,60,560,240),fill=(200,60,60)); im.save(WORK / 'im.png')
import random, datetime as dt
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.chart import BarChart, LineChart, PieChart, Reference
from openpyxl.formatting.rule import ColorScaleRule, DataBarRule, CellIsRule
from openpyxl.worksheet.table import Table, TableStyleInfo
from openpyxl.drawing.image import Image as XI
random.seed(5); th=Side(style='thin',color='888888'); B=Border(th,th,th,th)
AD=['Ayşe Yılmaz','Çağrı Öztürk','Ömer Şahin','İpek Güneş','Uğur Işık','Şule Ünal']; SE=['İstanbul','Iğdır','Ağrı','Çanakkale','Muğla']
def head(ws,r,cols):
    for i,c in enumerate(cols,1):
        x=ws.cell(r,i,c); x.font=Font(bold=True,color='FFFFFF'); x.fill=PatternFill('solid',fgColor='1F6F8B'); x.alignment=Alignment(horizontal='center',vertical='center',wrap_text=True); x.border=B
# 1 fatura
wb=Workbook(); ws=wb.active; ws.title='Fatura'; ws.merge_cells('A1:F1'); ws['A1']='SATIŞ FATURASI'; ws['A1'].font=Font(size=18,bold=True); ws['A1'].alignment=Alignment(horizontal='center')
ws['A3']='Müşteri:'; ws['B3']='Güneş İnşaat A.Ş.'; ws['E3']='Tarih:'; ws['F3']=dt.date(2026,12,24); ws['F3'].number_format='dd.mm.yyyy'
head(ws,5,['Sıra','Ürün','Miktar','Birim fiyat','KDV','Tutar'])
for i in range(12):
    r=6+i; ws.append([i+1,random.choice(['Çimento','Tuğla','Demir profil','Boya (şeffaf)']),random.randint(1,40),round(random.uniform(10,900),2),0.2,f'=C{r}*D{r}*(1+E{r})'])
    ws.cell(r,4).number_format='#,##0.00 "₺"'; ws.cell(r,5).number_format='0%'; ws.cell(r,6).number_format='#,##0.00 "₺"'
    for c in range(1,7): ws.cell(r,c).border=B
ws['E18']='TOPLAM'; ws['E18'].font=Font(bold=True); ws['F18']='=SUM(F6:F17)'; ws['F18'].number_format='#,##0.00 "₺"'; ws['F18'].font=Font(bold=True)
for c,w in zip('ABCDEF',(9,24,9,14,8,16)): ws.column_dimensions[c].width=w
wb.save(WORK / '1-fatura.xlsx')
# 2 uzun liste, baslik tekrari, yatay
wb=Workbook(); ws=wb.active; ws.title='Personel'; head(ws,1,['No','Ad Soyad','Şube','İşe giriş','Maaş','Not'])
for i in range(150): ws.append([i+1,random.choice(AD),random.choice(SE),dt.date(2015,1,1)+dt.timedelta(days=random.randint(0,4000)),random.randint(20000,90000),random.choice(['','Uzun bir açıklama metni, hücreden taşabilir','İzinli'])]); ws.cell(i+2,4).number_format='dd.mm.yyyy'; ws.cell(i+2,5).number_format='#,##0'
for c,w in zip('ABCDEF',(6,22,14,12,12,40)): ws.column_dimensions[c].width=w
ws.print_title_rows='1:1'; ws.page_setup.orientation='landscape'; ws.page_setup.paperSize=9; ws.oddFooter.center.text='Sayfa &P / &N'; ws.oddHeader.left.text='&A'; ws.freeze_panes='A2'; ws.auto_filter.ref='A1:F151'
ws.conditional_formatting.add('E2:E151',ColorScaleRule(start_type='min',start_color='F8696B',end_type='max',end_color='63BE7B'))
wb.save(WORK / '2-liste.xlsx')
# 3 genis tablo (sigmayan sutunlar) + sigdir ayarli ikinci sayfa
wb=Workbook(); ws=wb.active; ws.title='Geniş'
for s in (ws,wb.create_sheet('Sığdırılmış')):
    head(s,1,['Şube']+['Ocak','Şubat','Mart','Nisan','Mayıs','Haziran','Temmuz','Ağustos','Eylül','Ekim','Kasım','Aralık']+['Toplam'])
    for i in range(20):
        s.append([random.choice(SE)]+[random.randint(1000,99999)/7 for _ in range(12)]+[f'=SUM(B{i+2}:M{i+2})'])
        for c in range(2,15): s.cell(i+2,c).number_format='#,##0.00'
    for c in 'ABCDEFGHIJKLMN': s.column_dimensions[c].width=13
    s.page_setup.paperSize=9
s.sheet_properties.pageSetUpPr=__import__('openpyxl').worksheet.properties.PageSetupProperties(fitToPage=True); s.page_setup.fitToWidth=1; s.page_setup.fitToHeight=0; s.page_setup.orientation='landscape'
wb.save(WORK / '3-genis.xlsx')
# 4 grafik
wb=Workbook(); ws=wb.active; ws.title='Grafikler'; ws.append(['Ay','Gelir','Gider'])
for a in ['Ocak','Şubat','Mart','Nisan','Mayıs']: ws.append([a,random.randint(50,100),random.randint(20,80)])
c=BarChart(); c.title='Gelir ve gider'; c.add_data(Reference(ws,min_col=2,max_col=3,min_row=1,max_row=6),titles_from_data=True); c.set_categories(Reference(ws,min_col=1,min_row=2,max_row=6)); ws.add_chart(c,'E2')
p=PieChart(); p.title='Gelir dağılımı'; p.add_data(Reference(ws,min_col=2,min_row=1,max_row=6),titles_from_data=True); p.set_categories(Reference(ws,min_col=1,min_row=2,max_row=6)); p.width=12; ws.add_chart(p,'A19')
l=LineChart(); l.add_data(Reference(ws,min_col=2,max_col=3,min_row=1,max_row=6),titles_from_data=True); l.set_categories(Reference(ws,min_col=1,min_row=2,max_row=6)); l.width=12; ws.add_chart(l,'E35')
im=XI(str(WORK / 'im.png')); im.width,im.height=150,75; ws.add_image(im,'A9'); ws.page_setup.paperSize=9
wb.save(WORK / '4-grafik.xlsx')
# 5 bicimler
wb=Workbook(); ws=wb.active; ws.title='Biçimler'; ws.page_setup.paperSize=9
rows=[('Genel',1234.5678,'General'),('Binlik',-1234567.891,'#,##0.00'),('Yüzde',0.1234,'0.0%'),('Para TL','=1500*3','"₺"#,##0.00'),('Muhasebe',-2500.5,'_-* #,##0.00\\ "₺"_-;\\-* #,##0.00\\ "₺"_-;_-* "-"??\\ "₺"_-;_-@_-'),('Kısa tarih',dt.date(2026,3,7),'mm-dd-yy'),('Uzun tarih',dt.date(2026,3,7),'dd mmmm yyyy dddd'),('TR tarih',dt.date(2026,3,7),'[$-41F]d mmmm yyyy;@'),('Saat',dt.time(14,5),'hh:mm'),('Kesir',0.75,'# ?/?'),('Bilimsel',12345678,'0.00E+00'),('Kırmızı eksi',-42,'0;[Red]-0'),('Mantık',True,'General'),('Metin','00123','@'),('Çok satır','birinci satır\nikinci satır','General'),('Çok uzun sayı',123456789012,'General')]
for r in rows: ws.append([r[0],r[1]]); ws.cell(ws.max_row,2).number_format=r[2]
ws['B15'].alignment=Alignment(wrap_text=True); ws.column_dimensions['A'].width=18; ws.column_dimensions['B'].width=26
ws['D1']='döndürülmüş'; ws['D1'].alignment=Alignment(textRotation=45); ws['D3']='sağa'; ws['D3'].alignment=Alignment(horizontal='right'); ws['D4']='köprü'; ws['D4'].hyperlink='https://example.com'
for i in range(5): ws.cell(6+i,4,(i+1)*20)
ws.conditional_formatting.add('D6:D10',DataBarRule(start_type='num',start_value=0,end_type='num',end_value=100,color='638EC6')); ws.conditional_formatting.add('B2',CellIsRule(operator='lessThan',formula=['0'],font=Font(color='C00000')))
h=wb.create_sheet('Gizli sayfa'); h['A1']='GIZLISAYFA'; h.sheet_state='hidden'; ws.row_dimensions[13].hidden=True
t=wb.create_sheet('Tablo'); t.append(['Ürün','Adet','Fiyat']); [t.append([f'Ürün {i}',i,i*2.5]) for i in range(1,9)]; tb=Table(displayName='T1',ref='A1:C9'); tb.tableStyleInfo=TableStyleInfo(name='TableStyleMedium9',showRowStripes=True); t.add_table(tb)
wb.save(WORK / '5-bicim.xlsx')

# 6 degerler: mantiksal, hata, dikey yazi, kayitli sonucu olmayan formul
wb=Workbook(); ws=wb.active; ws.title='Değerler'; ws.page_setup.paperSize=9
ws['A1']=True; ws['A2']=False; ws['A3']='#N/A'; ws['A3'].data_type='e'; ws['A4']='#DIV/0!'; ws['A4'].data_type='e'; ws['A5']='=1+1'
for c,r,t in(('C1',90,'YUKARI'),('D1',180,'AŞAĞI'),('E1',255,'ALT')): ws[c]=t; ws[c].alignment=Alignment(textRotation=r)
ws.row_dimensions[1].height=60
wb.save(WORK / '6-degerler.xlsx')

cases = TESTS / "cases"
cases.mkdir(parents=True, exist_ok=True)
stored = [path for path in sorted(WORK.glob("*.xlsx")) if "degerler" not in path.name]
subprocess.run(["soffice", "--headless", "--convert-to", "xlsx:Calc MS Excel 2007 XML", "--outdir", str(cases), *map(str, stored)], check=True, capture_output=True)
shutil.copy(WORK / "6-degerler.xlsx", cases)
result = {}
subprocess.run(["soffice", "--headless", "--convert-to", "pdf", "--outdir", str(WORK), *[str(cases / path.name) for path in stored]], check=True, capture_output=True)
for path in stored:
    with pymupdf.open(WORK / f"{path.stem}.pdf") as pdf:
        result[path.name] = sorted(word[4] for page in pdf for word in page.get_text("words"))
(TESTS / "reference.json").write_text(json.dumps(result, ensure_ascii=False) + "\n", encoding="utf-8")
