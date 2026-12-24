"""Writes the presentations in test/powerpoint/cases and reference.json, what LibreOffice shows for them.

Needs python-pptx, Pillow, pymupdf and LibreOffice (soffice).

    python tools/office/make_powerpoint_cases.py
"""
import json
import subprocess
import tempfile
from pathlib import Path

import pymupdf

TESTS = Path(__file__).parents[2] / "test/powerpoint"
CASES = TESTS / "cases"
CASES.mkdir(parents=True, exist_ok=True)
WORK = Path(tempfile.mkdtemp())
import copy
from pptx import Presentation
from pptx.util import Cm, Pt, Emu
from pptx.dml.color import RGBColor
from pptx.enum.dml import MSO_THEME_COLOR
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR
from pptx.enum.shapes import MSO_SHAPE, MSO_CONNECTOR
from pptx.chart.data import CategoryChartData
from pptx.enum.chart import XL_CHART_TYPE, XL_LEGEND_POSITION
from pptx.oxml import parse_xml
from pptx.oxml.ns import qn
from PIL import Image, ImageDraw
im=Image.new('RGBA',(600,300),(0,0,0,0)); d=ImageDraw.Draw(im); d.ellipse((60,40,260,240),fill=(240,180,60,255)); d.rectangle((320,60,560,240),fill=(200,60,60,140)); im.save(WORK / 'pim.png')
def wide(p): p.slide_width,p.slide_height=Cm(33.867),Cm(19.05); return p
# 1 temel: baslik, madde, not, dizilis
p=wide(Presentation()); s=p.slides.add_slide(p.slide_layouts[0]); s.shapes.title.text='Yıllık Değerlendirme Sunumu'; s.placeholders[1].text='İstanbul · Çağrı Öztürk · 2026'
s=p.slides.add_slide(p.slide_layouts[1]); s.shapes.title.text='Gündem ve öncelikler'; tf=s.placeholders[1].text_frame; tf.text='Şirket hedefleri ve güncel durum'
for t,l in [('Büyüme oranı %12,5',1),('Üçüncü düzey açıklama ığüşöç',2),('Bütçe: 1.250.000 ₺',0),('Riskler ve önlemler',0)]: q=tf.add_paragraph(); q.text=t; q.level=l
s.notes_slide.notes_text_frame.text='KONUSMACINOTU'
s=p.slides.add_slide(p.slide_layouts[3]); s.shapes.title.text='İki sütunlu içerik'; s.placeholders[1].text='Sol taraf metni uzun bir cümle olarak satır kırılmasını denemek için yazıldı.'; s.placeholders[2].text='Sağ taraf'
s=p.slides.add_slide(p.slide_layouts[1]); s.shapes.title.text='GIZLISLAYT'; s._element.set('show','0')
p.save(CASES / '1-temel.pptx')
# 2 sekiller
p=wide(Presentation()); s=p.slides.add_slide(p.slide_layouts[6]); bg=s.background.fill; bg.solid(); bg.fore_color.rgb=RGBColor(0xF3,0xF7,0xFA)
for i,(k,c) in enumerate([(MSO_SHAPE.RECTANGLE,'1F6F8B'),(MSO_SHAPE.ROUNDED_RECTANGLE,'E07A3F'),(MSO_SHAPE.OVAL,'5B8C5A'),(MSO_SHAPE.RIGHT_ARROW,'8B5FBF'),(MSO_SHAPE.CHEVRON,'C0392B'),(MSO_SHAPE.STAR_5_POINT,'D4A017')]):
    x=s.shapes.add_shape(k,Cm(1.5+5.2*i),Cm(1.5),Cm(4.6),Cm(3.2)); x.fill.solid(); x.fill.fore_color.rgb=RGBColor.from_string(c); x.line.color.rgb=RGBColor(40,40,40); x.text_frame.text=f'Şekil {i+1}'; x.text_frame.paragraphs[0].alignment=PP_ALIGN.CENTER
g=s.shapes.add_shape(MSO_SHAPE.RECTANGLE,Cm(1.5),Cm(6),Cm(9),Cm(4)); g.fill.gradient(); g.fill.gradient_angle=0; g.text_frame.text='Geçişli dolgu'; g.shadow.inherit=False
r=s.shapes.add_textbox(Cm(12),Cm(6),Cm(8),Cm(2)); r.rotation=20; r.text_frame.text='Döndürülmüş yazı'; r.text_frame.paragraphs[0].runs[0].font.size=Pt(24)
s.shapes.add_picture(str(WORK / 'pim.png'),Cm(22),Cm(6),width=Cm(9)); c=s.shapes.add_connector(MSO_CONNECTOR.STRAIGHT,Cm(2),Cm(12),Cm(30),Cm(12)); c.line.width=Pt(3); c.line.color.rgb=RGBColor(200,0,0)
t=s.shapes.add_textbox(Cm(1.5),Cm(13),Cm(14),Cm(5)); f=t.text_frame; f.word_wrap=True
for txt,a in [('Kalın kırmızı',dict(bold=True)),('İtalik altı çizili',dict(italic=True,underline=True))]:
    q=f.add_paragraph(); u=q.add_run(); u.text=txt; u.font.size=Pt(20)
    for k,v in a.items(): setattr(u.font,k,v)
    if 'bold' in a: u.font.color.rgb=RGBColor(200,0,0)
q=f.add_paragraph(); q.alignment=PP_ALIGN.RIGHT; u=q.add_run(); u.text='Sağa yaslı Georgia'; u.font.name='Georgia'
gr=s.shapes.add_group_shape(); 
for i in range(3): z=gr.shapes.add_shape(MSO_SHAPE.OVAL,Cm(18+3*i),Cm(13),Cm(2.5),Cm(2.5)); z.fill.solid(); z.fill.fore_color.theme_color=MSO_THEME_COLOR.ACCENT_1
p.save(CASES / '2-sekiller.pptx')
# 3 tablo ve grafik
p=wide(Presentation()); s=p.slides.add_slide(p.slide_layouts[5]); s.shapes.title.text='Tablo'; t=s.shapes.add_table(5,4,Cm(2),Cm(5),Cm(28),Cm(8)).table
for i in range(5):
    for j in range(4): t.cell(i,j).text=['Bölge','Gelir','Gider','Fark'][j] if i==0 else ['Marmara','Ege','Akdeniz','Doğu Anadolu'][i-1] if j==0 else f'{(i*j*317)%997},{i}{j} ₺'
s=p.slides.add_slide(p.slide_layouts[5]); s.shapes.title.text='Grafikler'; cd=CategoryChartData(); cd.categories=['Ocak','Şubat','Mart','Nisan']; cd.add_series('Gelir',(12.5,18.2,15.1,22.4)); cd.add_series('Gider',(8,11,9.5,14))
ch=s.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED,Cm(1.5),Cm(4),Cm(15),Cm(13),cd).chart; ch.has_legend=True; ch.legend.position=XL_LEGEND_POSITION.BOTTOM; ch.plots[0].has_data_labels=True
cd2=CategoryChartData(); cd2.categories=['A','B','Ç']; cd2.add_series('Pay',(0.5,0.3,0.2)); pc=s.shapes.add_chart(XL_CHART_TYPE.PIE,Cm(18),Cm(4),Cm(14),Cm(13),cd2).chart; pc.has_title=False; pc.plots[0].has_data_labels=True; pc.plots[0].data_labels.number_format='0.0%'; pc.plots[0].data_labels.number_format_is_linked=False
p.save(CASES / '3-tablo-grafik.pptx')
# 4 4:3, alan: slayt no, tarih, altbilgi, sigdirma, dikey ortalama, cok uzun metin
p=Presentation(); s=p.slides.add_slide(p.slide_layouts[1]); s.shapes.title.text='Uzun bir başlık metni iki satıra bölünsün diye özellikle uzatıldı'
tf=s.placeholders[1].text_frame; tf.text='Satır 1'
for i in range(2,15): tf.add_paragraph().text=f'Madde {i}: taşan metnin küçültülmesi beklenir'
b=tf._txBody.find(qn('a:bodyPr')); [b.remove(c) for c in list(b)]; b.append(parse_xml('<a:normAutofit xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" fontScale="62500" lnSpcReduction="20000"/>'))
for ph in p.slide_layouts[1].placeholders:
    if ph.placeholder_format.type in (13,15,16): el=copy.deepcopy(ph._element); s.shapes._spTree.append(el)
b=s.shapes.add_textbox(Cm(2),Cm(16.5),Cm(10),Cm(1.2)); b.text_frame.text='Köprü'; b.text_frame.paragraphs[0].runs[0].hyperlink.address='https://example.com'
p.save(CASES / '4-dortuc.pptx')

result = {}
paths = sorted(CASES.glob("*.pptx"))
subprocess.run(["soffice", "--headless", "--convert-to", "pdf", "--outdir", str(WORK), *map(str, paths)], check=True, capture_output=True)
for path in paths:
    with pymupdf.open(WORK / f"{path.stem}.pdf") as pdf:
        result[path.name] = [{"width": round(page.rect.width), "height": round(page.rect.height), "text": "".join(word[4] for word in page.get_text("words"))} for page in pdf]
(TESTS / "reference.json").write_text(json.dumps(result, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
