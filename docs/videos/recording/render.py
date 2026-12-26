"""Render held Playwright frames at native scale, animated cursor cues and English voice."""
import json,sys,subprocess,hashlib,time
from pathlib import Path
from fractions import Fraction
import av
from PIL import Image
from artwork import card,point
from narrate import HERE,FILM,FPS,destination

def video(n,lang='en'):
    plan=json.loads((FILM/(n+'.json')).read_text())
    text=HERE/(n+'.json')
    assert plan['script']==hashlib.sha256(text.read_bytes()).hexdigest(), 'Re-run narration after a script edit'
    meta=json.loads(text.read_text())
    name=plan['stem']+('' if lang=='en' else '-ui-'+lang)
    dest=FILM/'masters'
    dest.mkdir(exist_ok=True)
    stills=FILM/'review'/name
    stills.mkdir(exist_ok=True,parents=True)
    path=FILM/(name+'.video.mp4')
    start=time.monotonic()
    with av.open(str(path),'w') as container:
        stream=container.add_stream('libx264', rate=FPS)
        stream.cctx.width,stream.cctx.height=1920,1080
        stream.cctx.pix_fmt='yuv420p'
        stream.cctx.thread_count=3
        stream.cctx.options={'preset':'ultrafast','crf':'14','g':'300','x264-params':'scenecut=40:aq-mode=1'}
        at=0
        def display(img,count,sample=None):
            nonlocal at
            if sample:
                img.resize((640,360),Image.Resampling.LANCZOS).save(stills/(sample+'.jpg'),quality=92)
            frame=av.VideoFrame.from_image(img).reformat(format='yuv420p')
            frame.time_base=Fraction(1,FPS)
            for i in range(count):
                frame.pts=at
                for packet in stream.encode(frame): container.mux(packet)
                at+=1
        display(card(n,meta,'opening'),3*FPS,'00-opening')
        for idx,scene in enumerate(plan['scenes'],1):
            slug=scene['id']
            ref=f'{idx:02}-{slug}'
            assert at==scene['start']
            count=scene['frames']
            if slug=='recap':
                display(card(n,meta,'recap'),count,ref)
                continue
            if n=='00' and slug in meta.get('illustrations',{}):
                from explainer import illustrate
                for image,duration,show in illustrate(meta['illustrations'][slug],count,meta):
                    display(image,duration,ref if show else None)
                continue
            src,key=meta.get('shots',{}).get(slug,[n,slug])
            folder=FILM/lang/src
            im=Image.open(folder/(key+'.png')).convert('RGB')
            assert im.size==(1920,1080)
            box=json.loads((folder/'targets.json').read_text())[key]
            display(im,6)
            for tick in range(14):
                display(point(im,box,tick/14),2)
            display(point(im,box,1),count-34,ref)
        display(card(n,meta,'closing'),5*FPS,'99-closing')
        assert at==plan['frames']
        for packet in stream.encode():container.mux(packet)
    subprocess.run(['ffmpeg','-loglevel','error','-y','-i',str(path),'-i',str(FILM/(n+'.wav')),
        '-map','0:v','-map','1:a','-c:v','copy','-c:a','aac','-b:a','160k','-ar','48000',
        '-ac','2','-movflags','+faststart','-metadata','title=SoilFER LIMS · '+meta['title'],
        str(dest/(name+'.mp4'))],check=True)
    path.unlink()
    print(name,at,'frames in',round(time.monotonic()-start,1),'seconds',flush=True)

if __name__=='__main__':
    for opt in sys.argv[1:]:
        video(*opt.split('/'))
