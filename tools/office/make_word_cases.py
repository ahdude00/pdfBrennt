"""Writes the Word documents in test/word/cases. Needs python-docx and Pillow.

    python tools/office/make_word_cases.py
"""
import tempfile
from pathlib import Path

OUTPUT = Path(__file__).parents[2] / "test/word/cases"
PICTURES = Path(tempfile.mkdtemp())
import random, copy
from docx import Document
from docx.shared import Pt, Cm, RGBColor, Emu
from docx.enum.text import WD_ALIGN_PARAGRAPH as AL, WD_TAB_ALIGNMENT as TA, WD_TAB_LEADER as TL, WD_BREAK
from docx.enum.section import WD_ORIENT, WD_SECTION
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml import parse_xml, OxmlElement
from docx.oxml.ns import qn, nsdecls
from PIL import Image, ImageDraw
im=Image.new('RGB',(600,300),(30,120,140)); d=ImageDraw.Draw(im); d.ellipse((60,40,260,240),fill=(240,180,60)); d.rectangle((320,60,560,240),fill=(200,60,60)); im.save(PICTURES / 'im.png'); im.save(PICTURES / 'im.jpg')
W="Şirketimizin ığdır şubesinde yürütülen çalışmalar kapsamında öğrencilerin güvenliği için gerekli tüm önlemler alınmış olup İstanbul Büyükşehir Belediyesi ile yapılan görüşmeler sonucunda üç aylık değerlendirme raporu hazırlanmıştır mahkeme davacı vekili dilekçe sözleşme hükümleri çerçevesinde taraflar arasında imzalanan protokol gereğince ödeme yükümlülüğü".split()
random.seed(3)
def P(n): 
    w=[random.choice(W) for _ in range(n)]; w[0]=w[0].capitalize(); return ' '.join(w)+'.'
def field(p,code):
    for t in('begin',None,'separate','x','end'):
        r=p.add_run()
        if t is None: e=OxmlElement('w:instrText'); e.set(qn('xml:space'),'preserve'); e.text=code
        elif t=='x': r.text='1'; continue
        else: e=OxmlElement('w:fldChar'); e.set(qn('w:fldCharType'),t)
        r._r.append(e)
def a4(d):
    s=d.sections[0]; s.page_width=Cm(21); s.page_height=Cm(29.7); s.left_margin=s.right_margin=s.top_margin=s.bottom_margin=Cm(2.5); return s
def font(d,n,sz):
    st=d.styles['Normal']; st.font.name=n; st.font.size=Pt(sz); st.element.rPr.rFonts.set(qn('w:eastAsia'),n); st.element.rPr.rFonts.set(qn('w:cs'),n)
# 1 dilekce
d=Document(); a4(d); font(d,'Times New Roman',12)
p=d.add_paragraph(); p.alignment=AL.CENTER; r=p.add_run('İSTANBUL ANADOLU 5. ASLİYE HUKUK MAHKEMESİ’NE'); r.bold=True
for k,v in [('DAVACI','Ayşe Yılmaz'),('VEKİLİ','Av. Çağrı Öztürk'),('DAVALI','Güneş İnşaat A.Ş.'),('KONU','Alacak davası hakkında')]:
    p=d.add_paragraph(); p.paragraph_format.tab_stops.add_tab_stop(Cm(4)); p.add_run(k).bold=True; p.add_run('\t: '+v)
for i in range(9):
    p=d.add_paragraph(style=None); p.alignment=AL.JUSTIFY; p.paragraph_format.first_line_indent=Cm(1.25); p.paragraph_format.line_spacing=1.5; p.add_run(P(60))
p=d.add_paragraph('Davacı Vekili'); p.alignment=AL.RIGHT
d.save(OUTPUT / '1-dilekce.docx')
# 2 rapor
d=Document(); s=a4(d)
h=s.header.paragraphs[0]; h.text='Yıllık Faaliyet Raporu\tGizli\t2026'; f=s.footer.paragraphs[0]; f.alignment=AL.CENTER; f.add_run('Sayfa '); field(f,'PAGE'); f.add_run(' / '); field(f,'NUMPAGES')
d.add_heading('Yıllık Faaliyet Raporu',0); d.add_heading('Giriş ve Özet',1); d.add_paragraph(P(70))
for st in('List Bullet','List Bullet 2','List Number','List Number'): d.add_paragraph(P(18),style=st)
d.add_heading('Şekil ve Görseller',2); d.add_picture(str(PICTURES / 'im.png'),width=Cm(9)); d.paragraphs[-1].alignment=AL.CENTER; d.add_paragraph('Şekil 1. Örnek görsel',style='Caption')
p=d.add_paragraph(); 
for t,k in[('kalın ','bold'),('italik ','italic'),('altı çizili ','underline'),('üstü çizili ','strike')]: setattr(p.add_run(t) if k in('bold','italic','underline') else p.add_run(t).font,k,True)
r=p.add_run('kırmızı '); r.font.color.rgb=RGBColor(200,0,0); r=p.add_run('x'); r2=p.add_run('2'); r2.font.superscript=True; r=p.add_run(' vurgulu'); r.font.highlight_color=7
d.add_heading('Tablo',2); t=d.add_table(rows=6,cols=4); t.style='Light Grid Accent 1'
for i,row in enumerate(t.rows):
    for j,c in enumerate(row.cells): c.text=['Birim','Bütçe','Gerçekleşen','Açıklama'][j] if i==0 else (f'{random.randint(1,99)}.{random.randint(100,999)},00 ₺' if j in(1,2) else P(5))
t=d.add_table(rows=3,cols=3); t.style='Table Grid'; t.cell(0,0).merge(t.cell(0,2)).text='Birleşik başlık'; t.cell(1,0).merge(t.cell(2,0)).text='Dikey birleşik'; t.cell(1,1).text='a'; t.cell(2,2).text='b'
t.cell(0,0)._tc.get_or_add_tcPr().append(parse_xml(f'<w:shd {nsdecls("w")} w:val="clear" w:color="auto" w:fill="FFE699"/>'))
n=d.add_section(WD_SECTION.NEW_PAGE); n.orientation=WD_ORIENT.LANDSCAPE; n.page_width,n.page_height=Cm(29.7),Cm(21); d.add_heading('Yatay bölüm',1); d.add_paragraph(P(120))
d.save(OUTPUT / '2-rapor.docx')
# 3 uzun calibri
d=Document(); a4(d); font(d,'Calibri',11)
for i in range(45):
    if i%7==0: d.add_heading(P(5),1+i%3)
    p=d.add_paragraph(P(random.randint(30,110))); p.alignment=[AL.LEFT,AL.JUSTIFY][i%2]; p.paragraph_format.space_after=Pt(8); p.paragraph_format.line_spacing=1.08
d.save(OUTPUT / '3-uzun-calibri.docx')
# 4 uzun tablo
d=Document(); a4(d); font(d,'Arial',10); d.add_paragraph('Personel listesi').runs[0].bold=True
t=d.add_table(rows=70,cols=5); t.style='Table Grid'; t.rows[0]._tr.get_or_add_trPr().append(parse_xml(f'<w:tblHeader {nsdecls("w")}/>'))
for i,row in enumerate(t.rows):
    for j,c in enumerate(row.cells): c.text=['Sıra','Ad Soyad','Görev','Tarih','Not'][j] if i==0 else [str(i),'Ömer Şahin','Uzman yardımcısı','01.02.2026',P(4+i%9)][j]
d.save(OUTPUT / '4-tablo.docx')
# 5 gelismis: dipnotsuz; yuzen gorsel, metin kutusu, sutun, sekme noktali, kopru
d=Document(); s=a4(d); font(d,'Cambria',11)
for a,b in[('Giriş','1'),('Yöntem ve kapsam','4'),('Sonuç','12')]:
    p=d.add_paragraph(); p.paragraph_format.tab_stops.add_tab_stop(Cm(16),TA.RIGHT,TL.DOTS); p.add_run(a+'\t'+b)
p=d.add_paragraph(); r=p.add_run(); r.add_picture(str(PICTURES / 'im.jpg'),width=Cm(5)); inl=r._r.find('.//'+qn('wp:inline')); 
an=parse_xml(f'<wp:anchor {nsdecls("wp")} distT="0" distB="0" distL="114300" distR="114300" simplePos="0" relativeHeight="2" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:align>right</wp:align></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="{inl.extent.cx}" cy="{inl.extent.cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapSquare wrapText="bothSides"/></wp:anchor>')
for ch in list(inl)[1:]: an.append(ch)
inl.getparent().replace(inl,an); p.add_run(P(110))
p=d.add_paragraph('Kutu: '); p._p.append(parse_xml('''<w:r xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="3" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>900000</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>100000</wp:posOffset></wp:positionV><wp:extent cx="2400000" cy="700000"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapTopAndBottom/><wp:docPr id="9" name="Kutu"/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2400000" cy="700000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="DDEEFF"/></a:solidFill><a:ln w="12700"><a:solidFill><a:srgbClr val="003366"/></a:solidFill></a:ln></wps:spPr><wps:txbx><w:txbxContent><w:p><w:r><w:t>Metin kutusu içeriği ğüşıöç</w:t></w:r></w:p></w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>'''))
n=d.add_section(WD_SECTION.CONTINUOUS); n._sectPr.append(parse_xml(f'<w:cols {nsdecls("w")} w:num="2" w:space="708"/>')) if n._sectPr.find(qn('w:cols')) is None else [n._sectPr.find(qn('w:cols')).set(qn('w:num'),'2')]
for i in range(5): p=d.add_paragraph(P(70)); p.alignment=AL.JUSTIFY
d.save(OUTPUT / '5-gelismis.docx')
# 6 degisiklik izleme
d=Document(); a4(d); font(d,'Times New Roman',12); p=d.add_paragraph('Madde 1 '); 
p._p.append(parse_xml(f'<w:del {nsdecls("w")} w:id="1" w:author="A" w:date="2026-01-01T00:00:00Z"><w:r><w:delText xml:space="preserve">SILINEN </w:delText></w:r></w:del>')); p._p.append(parse_xml(f'<w:ins {nsdecls("w")} w:id="2" w:author="A" w:date="2026-01-01T00:00:00Z"><w:r><w:t xml:space="preserve">EKLENEN </w:t></w:r></w:ins>')); p.add_run(P(20))
r=p.add_run(' gizli'); r.font.hidden=True
d.save(OUTPUT / '6-izleme.docx')
