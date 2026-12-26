"""Generate each English caption as speech and timestamp it at the sample boundary."""
import os, re, json, sys, hashlib, subprocess
from pathlib import Path
import numpy as np
from scipy.io import wavfile
import sherpa_onnx as sh
import pyloudnorm as pyln

HERE = Path(__file__).resolve().parent
FILM = Path(os.environ['FILM']).resolve()
MODEL = FILM / 'vits-piper-en_GB-jenny_dioco-medium'
RATE, FPS = 22050, 30
FRAME = RATE // FPS
NAMES = ['explainer','finding-your-way','setup','one-sample','receive-a-box','preparation',
         'start-a-run','import-and-spectra','failed-checks','review','certificates',
         'data-results','equipment','simple-version']
LANG = ['en','fr','pt']


def destination(n):
    return HERE.parent / ('tutorial/'+n+'-'+NAMES[int(n)] if n!='00' else 'explainer')


def split_lines(text):
    if len(text)<=42:
        return text
    parts = [(abs(len(text)-2*i) + (9 if text[i-1:i] in '.,' and i < len(text)/2 else 0),i)
             for i,ch in enumerate(text) if ch==' ' and max(i,len(text)-i-1)<=42]
    if not parts:
        return None
    i=min(parts)[1]
    return text[:i]+'\n'+text[i+1:]


def cues(text, desired=0):
    # Score possible breaks. Keep a sentence together when it fits.
    words = text.split()
    best = {(0,0):(0,[])}
    for end in range(1,len(words)+1):
        for start in range(end-1,-1,-1):
            phrase = ' '.join(words[start:end])
            if len(phrase)>85:
                break
            lines = split_lines(phrase)
            if not lines:
                continue
            penalty = 0 if end==len(words) or phrase[-1] in '.?!' else 8 if phrase[-1] in ',;:' else 27
            if end!=len(words) and words[end-1].lower() in ('the','a','an','to','of','your','le','la','de','o','e','a','do','da'):
                penalty+=28
            for k in range(8):
                if (start,k) not in best:
                    continue
                prev,rows = best[start,k]
                score = prev+penalty+20+((len(phrase)-58)/9)**2
                if score<best.get((end,k+1),(1e6,))[0]:
                    best[end,k+1]=(score,rows+[lines])
    return min((v+(90*abs(k-desired) if desired else 0),rows)
               for (end,k),(v,rows) in best.items() if end==len(words))[1]


def clock(t, sep=','):
    s,ms=divmod(round(t*1000),1000)
    return f'{s//3600:02}:{s//60%60:02}:{s%60:02}{sep}{ms:03}'


def voice():
    return sh.OfflineTts(sh.OfflineTtsConfig(model=sh.OfflineTtsModelConfig(
        vits=sh.OfflineTtsVitsModelConfig(model=str(next(MODEL.glob('*.onnx'))),
          tokens=str(MODEL/'tokens.txt'),data_dir=str(MODEL/'espeak-ng-data'),noise_scale=.4,noise_scale_w=.5),
        provider='cpu',num_threads=1)))


def speak(tts, text):
    text = text.replace('\n',' ').replace('SoilFER','Soil Fair').replace('LIMS','Lims')
    for key,value in {'QC':'Q C','PDF':'P D F','KoboToolbox':'Kobo Toolbox',
                      'pH':'P H','MIT':'M I T','OK':'okay','1.28.1':'one point twenty eight point one'}.items():
        text = re.sub(r'\b'+re.escape(key)+r'\b',value,text)
    if text[-1] not in '!?.,':
        text += ','
    cache=FILM/'speech'
    cache.mkdir(exist_ok=True)
    file=cache/(hashlib.sha256(('v3'+text).encode()).hexdigest()+'.npy')
    if not file.exists():
        a = tts.generate(text,speed=.81)
        assert a.sample_rate==RATE and len(a.samples)>5000, text
        x=np.asarray(a.samples,dtype=np.float32)
        active=np.flatnonzero(abs(x)>.004)
        x=x[max(0,active[0]-1400):active[-1]+2200]
        x*=10**((-18-pyln.Meter(RATE).integrated_loudness(x))/20)
        np.save(file,x)
    return np.load(file)


def stretch(x, factor):
    if abs(1-factor)<.009:
        return x
    res=subprocess.run(['ffmpeg','-loglevel','error','-f','f32le','-ar',str(RATE),'-i','pipe:0',
        '-af',f'atempo={factor:.6f}','-f','f32le','pipe:1'],input=x.tobytes(),capture_output=True,check=True)
    return np.frombuffer(res.stdout,dtype=np.float32)


def create(n, tts):
    data=json.loads((HERE/(n+'.json')).read_text())
    out=destination(n)
    out.mkdir(exist_ok=True,parents=True)
    stem='soilfer-'+(n+'-' if n!='00' else '')+NAMES[int(n)]
    plan={'stem':stem,'key':n,'scenes':[]}
    subtitle={lang:[] for lang in LANG}
    doc=['# '+data['title'],'', '**Audience**  '+data['role'],'',data['summary'],'',
         'SoilFER LIMS 1.28.1 · December 2026 · English narration · Demo Soil Lab','',
         '| Start | Shot | Narration |','| --- | --- | --- |','| 00:00 | Title and audience | |']
    pieces=[np.zeros(3*RATE)]
    frame=3*FPS
    for slug,en,fr,pt in data['scenes']:
        rows=cues(en)
        chunks=[speak(tts,row) for row in rows]
        spoken=sum(map(len,chunks))/RATE
        # The recap has exactly 300 frames. Other sections retain natural breathing room.
        pad=.19
        gap=.22
        spaces=pad*2+gap*(len(rows)-1)
        if slug=='recap':
            duration=10
        elif n=='00' and slug in data.get('fiveSeconds',[]):
            duration=5
        else:
            duration=max(3.1,spoken+spaces,len(en.split())*60/134)
        length=round(duration*FPS)
        room=length*FRAME
        if spoken+spaces>duration+.005:
            factor=spoken/(duration-spaces-.07)
            chunks=[stretch(x,factor) for x in chunks]
        quiet=room-sum(map(len,chunks))
        assert quiet>0,(n,slug,quiet)
        head=min(round(.28*RATE),int(quiet/(len(rows)+1)))
        space=min(round(.38*RATE),round((quiet-head*2)/max(1,len(rows)-1)))
        frag=np.zeros(room)
        at=head
        edges=[]
        for x in chunks:
            frag[at:at+len(x)]=x
            edges.append(((frame*FRAME+at)/RATE,(frame*FRAME+at+len(x))/RATE))
            at+=len(x)+space
        for lang,text in zip(LANG,[en,fr,pt]):
            # Keep each translated phrase on the exact English recording boundaries.
            if lang=='en':
                captions=rows
            else:
                phrases=text if isinstance(text,list) else [text]
                captions=[split_lines(phrase) for phrase in phrases]
                assert len(captions)==len(edges) and all(captions),(n,slug,lang)
            for line,(start,end) in zip(captions,edges):
                subtitle[lang].append((start,end,line))
        plan['scenes'].append(dict(id=slug,start=frame,frames=length,caption=en))
        doc.append(f'| {frame//1800:02}:{frame//30%60:02} | {slug} | {en} |')
        pieces.append(frag)
        frame+=length
    doc.extend([f'| {frame//1800:02}:{frame//30%60:02} | End card | |',''])
    (out/'script.md').write_text('\n'.join(doc))
    pieces.append(np.zeros(5*RATE))
    plan['frames']=frame+5*FPS
    plan['script']=hashlib.sha256((HERE/(n+'.json')).read_bytes()).hexdigest()
    y=np.concatenate(pieces)
    meter=pyln.Meter(RATE)
    # Soft limiter protects the AAC encoder. Re-measure after limiting.
    y*=10**((-15.7-meter.integrated_loudness(y))/20)
    y=.82*np.tanh(y/.82)
    y*=10**((-16-meter.integrated_loudness(y))/20)
    wavfile.write(FILM/(n+'.wav'),RATE,(np.clip(y,-.94,.94)*32767).astype('int16'))
    for lang in LANG:
        (out/(lang+'.srt')).write_text(''.join(f'{i+1}\n{clock(a)} --> {clock(b)}\n{line}\n\n'
              for i,(a,b,line) in enumerate(subtitle[lang])).rstrip()+'\n')
    (FILM/(n+'.json')).write_text(json.dumps(plan,indent=2))
    print(n,clock(plan['frames']/FPS),len(subtitle['en']),'cues',flush=True)


if __name__=='__main__':
    tts=voice()
    for n in sys.argv[1:]:
        create(n,tts)
