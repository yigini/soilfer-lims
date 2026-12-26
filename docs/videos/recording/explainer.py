"""Original 16:9 line illustrations for the field-to-laboratory story."""
from PIL import Image,ImageDraw
from artwork import W,H,INK,GOLD,RUST,PAPER,GRAY,DARK,face,set_text
import math

def icon(d,kind,x,y,r):
    def xy(a,b):
        return round(x+a*r/100),round(y+b*r/100)
    def line(*points,w=5,c=INK):
        d.line([xy(*p) for p in points],fill=c,width=max(2,round(w*r/100)),joint='curve')
    def rect(a,b,c,e,fill=PAPER,w=5):
        d.rounded_rectangle((*xy(a,b),*xy(c,e)),round(r*.06),fill=fill,outline=INK,width=round(w*r/100))
    if kind=='bag':
        rect(-64,-84,64,86,'#EEE1CF')
        d.polygon([xy(-60,19),xy(-42,14),xy(7,25),xy(61,14),xy(61,81),xy(-60,81)],fill=RUST)
        line((-61,-69),(61,-69))
        rect(-46,-39,46,43,'white',3)
        for j in range(19):
            u=-36+j*4
            line((u,-23),(u,6),w=[1,3,2,1,1,2,2][j%7])
        d.text(xy(0,24),'FIELD-2026-017',font=face(round(r*.095)),anchor='mm',fill=INK)
        for a,b in [(-50,44),(40,53),(-20,74),(-22,62),(4,53),(41,69),(21,70),(-39,66)]:
            d.ellipse((*xy(a,b),*xy(a+4,b+3)),fill=GOLD)
    elif kind=='field':
        line((-65,37),(-4,7),(64,37),(3,72),(-65,37))
        for i in [0,14,28,42]:
            line((-49+i,43+i*.46),(11+i,15+i*.45),w=3)
        d.ellipse((*xy(-36,-76),*xy(36,-4)),fill=INK)
        d.polygon([xy(-31,-22),xy(0,21),xy(31,-22)],fill=INK)
        d.ellipse((*xy(-16,-56),*xy(16,-24)),fill=PAPER)
    elif kind=='flask':
        d.polygon([xy(-48,59),xy(-23,9),xy(22,9),xy(48,59)],fill=RUST)
        line((-30,-65),(30,-65))
        line((-20,-63),(-20,-15),(-61,60),(-53,69),(53,69),(61,60),(20,-15),(20,-63))
        for j in range(3): line((-18,j*14-50),(-8,j*14-50),w=3)
        for a,b in [(-19,32),(2,19),(11,44)]: d.ellipse((*xy(a,b),*xy(a+9,b+9)),fill=PAPER)
    elif kind=='pass':
        d.ellipse((*xy(-62,-62),*xy(62,62)),fill=PAPER,outline=INK,width=6)
        line((-35,-4),(-7,24),(36,-23),w=11,c=RUST)
    elif kind=='bars':
        for j in range(3):
            rect(-56+41*j,19-32*j,-31+41*j,61,[PAPER,RUST,INK][j])
        line((-62,-10),(16,-73),(37,-67),w=4)
    elif kind=='sieve':
        rect(-71,-16,71,26)
        for j in range(12): line((-60+j*10,-10),(-60+j*10,19),w=2)
        line((-66,5),(66,5),w=2)
        for j in range(23):
            a,b=j*37%98-51,(-60+j%6*6) if j%3 else (38+j%9*4)
            d.ellipse((*xy(a,b),*xy(a+7,b+7)),fill=RUST)
    else:
        rect(-51,-68,51,68)
        for j in range(4):line((-34,-44+j*19),(31,-44+j*19),w=4)
        if kind=='grid':
            for j in range(3):line((-30+26*j,-43),(-30+26*j,36),w=3)
        if kind=='report':
            d.ellipse((*xy(2,9),*xy(57,64)),fill=RUST)
            line((13,37),(25,48),(45,25),c=PAPER,w=5)

def diagram(kind,t):
    img=Image.new('RGB',(W,H),PAPER)
    d=ImageDraw.Draw(img)
    d.text((114,88),'SoilFER LIMS',font=face(38,'ExtraBold'),fill=INK,anchor='lt')
    d.text((1804,97),'DEMO SOIL LAB     /     DECEMBER 2026',font=face(25),fill=GRAY,anchor='rt')
    d.line((114,161,1806,161),fill='#D8CFC4',width=2)
    d.rectangle((0,1057,W,1080),fill=RUST)
    d.rectangle((0,1057,round(W*t),1080),fill=GOLD)
    if kind in ('bag','manual','status'):
        head,sub,tag,symbol={
            'bag':('Which field did this soil come from?','A question for the laboratory','01    /    SAMPLE IDENTITY','bag'),
            'manual':('The Sample Journey','Lab User Manual & Admin Guide','GETTING STARTED','report'),
            'status':('Tunisia and Mozambique','Pilot laboratories since November 2026','RELEASED    /    VERSION 1.28.1','field')
        }[kind]
        d.text((114,304),tag,font=face(32),fill=RUST,anchor='lt')
        end=set_text(d,(108,407),head,88,995,DARK,'ExtraBold',18)
        set_text(d,(114,end+35),sub,40,1010,GRAY,'Semibold')
        dx=int(120*(1-min(1,t*3))**3)
        d.ellipse((1180,244,1780,844),fill=GOLD)
        icon(d,symbol,1480+dx,540,286)
        d.line((115,373,115+int(380*t),373),fill=GOLD,width=9)
    elif kind=='languages':
        set_text(d,(110,270),'One lab or a network',85,1630,DARK,'ExtraBold')
        set_text(d,(115,411),'Free and open source   ·   MIT licence',43,1640,GRAY,'Semibold')
        for i,(code,name) in enumerate([('EN','English'),('FR','Français'),('PT','Português'),('ES','Español')]):
            a=120+i*430
            d.line((a,593,a+330,593),fill=GOLD if t>i/5 else '#DBD2C7',width=8)
            d.text((a,635),code,font=face(68,'ExtraBold'),fill=RUST,anchor='lt')
            d.text((a,741),name,font=face(45,'Semibold'),fill=INK,anchor='lt')
    else:
        title,stops={
         'route':('One record follows the sample',[('field','Field record'),('flask','Laboratory'),('bars','Results'),('report','Soil information')]),
         'steps':('Six steps in the laboratory',[('bag','Receive'),('sieve','Prepare'),('flask','Analyse'),('pass','Check'),('bars','Review'),('report','Report')]),
         'paper':('Where can the link break?',[('bag','Loose label'),('paper','Paper notes'),('grid','Unchecked spreadsheet')])
        }[kind]
        set_text(d,(108,240),title,78,1730,DARK,'ExtraBold')
        interval=1650/len(stops)
        left=135+interval/2
        y=573
        d.line((left,y,W-left,y),fill='#DED6CC',width=7)
        d.line((left,y,left+t*(W-2*left),y),fill=GOLD,width=8)
        for i,(shape,label) in enumerate(stops):
            x=round(left+interval*i)
            r=101 if kind=='steps' else 132
            d.ellipse((x-r,y-r,x+r,y+r),fill=GOLD if t>=(i-.02)/(len(stops)-1) else '#EDE5D9')
            icon(d,shape,x,y,int(r*.82))
            d.text((x,763),label,font=face(37),anchor='mt',fill=INK)
    return img

def illustrate(kind,count,meta):
    ticks=42
    for i in range(ticks):
        t=i/(ticks-1)
        yield diagram(kind,t),round(count*.77*(i+1)/ticks)-round(count*.77*i/ticks),False
    yield diagram(kind,1),count-round(count*.77),True
