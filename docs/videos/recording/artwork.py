"""Parametric field illustration, title typography and target motion at the delivery size."""
import math, os, random
from functools import lru_cache
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

W,H=1920,1080
INK,GOLD,RUST,GRAY,DARK,PAPER='#322012','#FEBC10','#903A1F','#665C53','#480000','#FAF8F3'
FONT=Path(os.environ.get('OPEN_SANS','/usr/share/fonts/truetype/open-sans'))


@lru_cache(None)
def face(size,weight='Bold'):
    return ImageFont.truetype(str(FONT/f'OpenSans-{weight}.ttf'),size)


def set_text(draw,xy,content,size,width,color=INK,weight='Bold',gap=10):
    font=face(size,weight)
    lines=[]
    for word in content.split():
        if lines and font.getlength(lines[-1]+' '+word)<=width:
            lines[-1]+=' '+word
        else:
            lines.append(word)
    x,y=xy
    for line in lines:
        assert font.getlength(line)<=width,line
        draw.text((x,y),line,fill=color,font=font,anchor='lt')
        y+=size+gap
    return y


def land(draw,index):
    # A cutaway of a planted field. All the textures are deterministic.
    rng=random.Random(137+index)
    x0=1530
    draw.ellipse((x0-255,207,x0+255,717),fill=GOLD)
    def ridge(f,c):
        draw.polygon([(0,H)]+[(x,f(x)) for x in range(0,W+4,4)]+[(W,H)],fill=c)
    ridge(lambda x:975-x*.205+37*math.cos(x/128),'#F1D394')
    ridge(lambda x:940-x*.18+44*math.sin(x/135),'#DFA04D')
    # Far windbreak
    for col in range(14):
        x=1020+col*24+rng.randint(-6,6)
        y=int(940-x*.18+44*math.sin(x/135))
        rad=rng.randrange(9,16)
        draw.rounded_rectangle((x-rad,y-rng.randrange(36,84),x+rad,y+5),radius=rad,fill='#A85D32')
    ridge(lambda x:870-x*.08+38*math.sin(x/241+1),'#B95225')
    for j in range(21):
        a,b=1400+j*30,880+j*72
        y=int(870-a*.08+38*math.sin(a/241+1))
        draw.polygon([(a,y+4),(a+7,y+6),(b+41,980),(b,980)],fill='#E8883D')
    ridge(lambda x:842+x*.03+32*math.sin(x/304),'#F5AD2B')
    ridge(lambda x:889+x*.018+39*math.sin(x/360),RUST)
    ridge(lambda x:971+26*math.sin(x/195),INK)
    for i in range(450):
        x=rng.randint(0,W)
        y=rng.randint(927,1080)
        if y<909+x*.018+39*math.sin(x/360): continue
        r=rng.choice([1,1,2,2,3,5])
        draw.ellipse((x,y,x+r*2,y+r),fill='#B75E35' if y>971+26*math.sin(x/195) else '#E48144')
    # Soil core, printed graduations and rooted seedling
    draw.rounded_rectangle((1448,546,1612,994),radius=81,fill=PAPER)
    draw.rounded_rectangle((1457,555,1603,984),radius=73,fill=INK)
    for y in range(588,951,24):
        draw.line((1456,y,1478 if y%48==12 else 1468,y),fill=GOLD,width=3)
    for k in (-1,1):
        for j in range(1,8):
            x,y=x0,590+j*40
            dx=k*rng.randint(29,57)
            draw.line([(x,y),(x+dx*.5,y+22),(x+dx*.8,y+27),(x+dx,y+54)],fill='#E9B662',width=3)
    draw.line([(x0,548),(x0,795),(1524,811),(x0,841),(1524,947)],fill=GOLD,width=5)
    draw.line((x0,547,x0,400),fill=INK,width=10)
    for k,y,l in [(1,462,161),(-1,520,201)]:
        def leaf(s):
            t=s/80
            return [(x0+k*l*t,y-l*.69*t+side*l*.227*math.sin(math.pi*t)**.8) for side in (-1,1)]
        draw.polygon([leaf(s)[0] for s in range(81)]+[leaf(s)[1] for s in range(80,-1,-1)],fill=INK)
        draw.line((x0,y,x0+k*l*.78,y-l*.54),fill=GOLD,width=4)


def card(n,meta,kind):
    img=Image.new('RGB',(W,H),PAPER)
    d=ImageDraw.Draw(img)
    land(d,int(n))
    d.rounded_rectangle((112,86,125,133),5,fill=GOLD)
    d.text((147,86),'SoilFER LIMS',font=face(48,'ExtraBold'),fill=INK,anchor='lt')
    d.text((1802,98),'Version 1.28.1, December 2026',font=face(29,'Semibold'),anchor='rt',fill=GRAY)
    d.line((112,173,1808,173),fill='#D8CFC4',width=2)
    if kind=='recap':
        label='CHAPTER '+n+'    /    RECAP'
        title=meta['scenes'][-1][1]
        sub=''
    else:
        label=('CHAPTER '+n+'    /    '+('TUTORIAL' if kind=='opening' else 'END OF CHAPTER')) if n!='00' else 'FIELD TO LABORATORY'
        title=meta['title']
        sub=meta['role'] if kind=='opening' else 'Manual   ·   github.com/yigini/soilfer-lims/tree/main/docs/book/src'
    d.text((114,264),label,font=face(30),fill=RUST,anchor='lt')
    size=60 if kind=='recap' else 88
    while True:
        copy=img.copy()
        bottom=set_text(ImageDraw.Draw(copy),(108,345),title,size,1060,DARK,'Bold' if kind=='recap' else 'ExtraBold',14)
        if bottom<693:break
        size-=3
    if sub:
        set_text(ImageDraw.Draw(copy),(114,bottom+23),sub,36 if kind=='opening' else 30,1080,GRAY,'Semibold')
    return copy


def point(im,box,phase):
    # A short eased pointer movement and expanding click ring. Keep controls legible.
    if not box:return im
    x,y,w,h=[round(box[q]) for q in ('x','y','width','height')]
    px=max(24,min(W-28,x+w+7 if x+w<W-76 else x-6))
    py=max(18,min(H-49,y+int(.55*h)))
    image=im.copy()
    d=ImageDraw.Draw(image,'RGBA')
    if phase>=.48:
        bounds=(max(2,x-6),max(2,y-6),min(W-3,x+w+6),min(H-3,y+h+6))
        d.rounded_rectangle(bounds,9,outline=(125,50,24,220),width=6)
        d.rounded_rectangle(bounds,9,outline=(255,194,30,255),width=4)
    if phase<1:
        offset=max(0,1-phase/.48)**2
        px+=int((80 if px<1700 else -80)*offset)
        py+=int((55 if py<870 else -55)*offset)
        if phase>.43:
            t=(phase-.43)/.57
            r=10+round(38*t)
            d.ellipse((px-r,py-r,px+r,py+r),outline=(245,159,12,int(255*(1-t))),width=6)
        k=-1 if px>1770 else 1
        pts=[(px+k*u,py+v) for u,v in [(0,0),(2,34),(11,27),(18,41),(25,37),(18,24),(30,24),(0,0)]]
        d.polygon(pts,fill=INK)
        d.line(pts,fill='white',width=2,joint='curve')
    return image
