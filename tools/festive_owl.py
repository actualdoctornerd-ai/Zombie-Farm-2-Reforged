"""Festive Foul Owl (Christmas 2026): Foul Owl's own animation sheets with his coat turned red,
his fur white and Zanta's hat on his head in place of the top hat, plus the event's catalog.

Run from anywhere: python tools/festive_owl.py  (about a minute; needs numpy and scipy)
"""
import json,math,os
from PIL import Image
import numpy as np
from scipy import ndimage as nd
ROOT=os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','public','assets','epic-bosses')
d=os.path.join(ROOT,'foul-owl','')
HEAD_X,HEAD=187,94
W,H=375,275
def ramp(l,pts):
    xs=[p[0] for p in pts]
    return np.stack([np.interp(l,xs,[p[1][i] for p in pts]) for i in range(3)],-1)
A=json.load(open(d+'catalog.json'))['animations']
z=Image.open(os.path.join(ROOT,'..','zombie','ZombieSheet.png')).convert('RGBA')
hat=np.array(z.crop((435,106,510,190))); 
lab,n=nd.label(hat[...,3]>40)          # hat+strap+beard are one sprite: cut below the brim
h=hat.copy(); yy,xx=np.mgrid[0:84,0:75]; cut=(yy>47)|((yy>44)&(xx<56)); cut|=(xx>44)&(xx<56)&(yy>47); h[cut]=0
lab,n=nd.label(h[...,3]>40); sz=nd.sum(h[...,3]>40,lab,range(1,n+1)); h[(lab>0)&(lab!=1+int(np.argmax(sz)))]=0
santa=Image.fromarray(h); S=.84
santa=santa.resize((round(75*S),round(84*S)),Image.LANCZOS)
ANCH=(30*S,37*S)
def hatmask(a):
    r,g,b,al=[a[...,i] for i in range(4)]
    m=(abs(r-27)<=3)&(abs(g-27)<=3)&(abs(b-27)<=3)&(al>200)
    lab,n=nd.label(nd.binary_dilation(m,iterations=2)); sz=nd.sum(m,lab,range(1,n+1)); k=1+int(np.argmax(sz))
    full=lab==k
    badge=(r>b+35)&(r>70)&(r<190)&(g<135)&(g>40)&(al>200)
    return nd.binary_closing((m&full)|(badge&nd.binary_dilation(full,iterations=3)),iterations=1)
def patch(a,m,scale=2,R=40):
    cy,cx=nd.center_of_mass(m)
    im=Image.fromarray((m*255).astype('uint8')).transform((2*R,2*R),Image.AFFINE,(1,0,cx-R,0,1,cy-R),Image.BILINEAR)
    return im,(cx,cy)
frames={n:[np.array(Image.open(d+v['file']).convert('RGBA').crop((i*W,0,i*W+W,H))).astype(int) for i in range(v['frameCount'])] for n,v in A.items()}

ref0=frames['idle'][0]
def core(a):
    r,g,b,al=[a[...,i] for i in range(4)]
    return (abs(r-27)<=3)&(abs(g-27)<=3)&(abs(b-27)<=3)&(al>200)
def blob(a):
    """whole top hat: dark/sheen/badge pixels hanging together around the grey-27 felt"""
    r,g,b,al=[a[...,i] for i in range(4)]; hi=a[...,:3].max(-1); m=core(a)
    lab,n=nd.label(nd.binary_dilation(m,iterations=3)); sz=nd.sum(m,lab,range(1,n+1)); f=lab==1+int(np.argmax(sz))
    return f&m
T0=blob(ref0); C0=nd.center_of_mass(T0)
hi0=ref0[...,:3].max(-1); r0,g0,b0=[ref0[...,i] for i in range(3)]
sil=nd.binary_fill_holes(nd.binary_closing(nd.binary_dilation(T0,iterations=4)&((hi0<60)|((b0>r0+20)&(hi0<115)&(r0<60))|((r0>b0+35)&(g0<135)&(r0<190))),iterations=2))
yy0,xx0=np.mgrid[0:H,0:W]; sil&=(abs(yy0-C0[0])<20)&(abs(xx0-C0[1])<19)
def fit(a):
    m=blob(a); c=nd.center_of_mass(m); best=(1e9,0,0,0)
    P=a[...,:3]*(a[...,3:]>60)
    ty,tx=np.where(sil); col=ref0[ty,tx,:3]; ry,rx=ty-C0[0],tx-C0[1]
    for t in range(-70,71,2):
        th=math.radians(t); X=rx*math.cos(th)-ry*math.sin(th); Yv=rx*math.sin(th)+ry*math.cos(th)
        for dy in range(-4,5,1):
            for dx in range(-4,5,1):
                yi=np.rint(Yv+c[0]+dy).astype(int).clip(0,H-1); xi=np.rint(X+c[1]+dx).astype(int).clip(0,W-1)
                e=abs(P[yi,xi]-col).sum(1).clip(0,200).mean()
                if e<best[0]: best=(e,t,dx,dy)
    e,t,dx,dy=best; cx,cy=c[1]+dx,c[0]+dy; th=math.radians(t)
    X=(xx0-cx)*math.cos(th)+(yy0-cy)*math.sin(th)+C0[1]; Yv=-(xx0-cx)*math.sin(th)+(yy0-cy)*math.cos(th)+C0[0]
    M=nd.map_coordinates(sil.astype(float),[Yv,X],order=1)>.4
    return M,(cx,cy),(1-e/200,t)
def fest(a,name,i):
    m,c,(sc,t)=fit(a)
    r,g,b,al=[a[...,k] for k in range(4)]; hi=a[...,:3].max(-1); lum=(r*3+g*6+b)/10
    detached=name=='defeat' and i>=2
    ys,xs=np.where(al>60); y0,y1=ys.min(),ys.max(); Y=np.arange(H)[:,None]
    def keep(q,n):
        l,k=nd.label(q,np.ones((3,3))); s=nd.sum(q,l,range(1,k+1)) if k else []; return np.isin(l,[j+1 for j,v in enumerate(s) if v>=n])
    near=nd.binary_dilation(m,iterations=2); 
    fc=keep((abs(r-67)<=8)&(abs(g-58)<=8)&(abs(b-40)<=9)&~near,14)
    cc=keep((hi>=28)&(hi<=46)&(abs(r-g)<=7)&(abs(g-b)<=14)&(r>=22)&(al>240)&~near,25)
    fo=(r-b>=8)&(hi<100)&(r>=g)&(r-g<30)&(al>200)&~(near&(r>70)); fm=nd.binary_dilation(fc,iterations=30,mask=fo|fc)
    co=(hi<60)&(al>200)&(b>=r)&(hi>=10)&(Y<y1-.1*(y1-y0))&~near&~fm; cm=nd.binary_dilation(cc,iterations=24,mask=co|cc)
    o=a.copy()
    o[...,:3][fm]=ramp(lum,[(0,(90,100,115)),(22,(190,203,216)),(50,(225,233,240)),(57,(250,252,255)),(110,(255,255,255))])[fm]
    o[...,:3][cm]=ramp(lum,[(0,(90,4,10)),(14,(140,12,20)),(30,(205,28,32)),(60,(230,70,70))])[cm]
    sheen=(hi<115)&(al>0)&~((r>g+25)&(g<50))
    kill=m|(nd.binary_dilation(m,iterations=3)&(sheen|((r>b+30)&(r<190)&(g<135))))
    if detached:
        l,k=nd.label(al>20); ids=np.unique(l[m]); # a hat flying free is its own blob
        for q in ids:
            if q and (l==q).sum()<1800: kill|=l==q
    kill&=~(fm&~m)
    o[kill]=0
    if not detached:
        op=o[...,3]>60
        for y,x in zip(*np.where(kill)):
            up=(x-c[0])*math.sin(math.radians(t))*-1+(y-c[1])*math.cos(math.radians(t))
            if up>2: o[y,x]=(174,237,240,255)
    else:
        l,k=nd.label(o[...,3]>20)
        for q in range(1,k+1):
            if (l==q).sum()<120 and nd.binary_dilation(m,iterations=10)[l==q].any(): o[l==q]=0
    res=Image.fromarray(o.clip(0,255).astype('uint8'))
    tt=t-14-(10 if (name,i)==('attack',7) else 5 if (name,i)==('attack',6) else 10 if (name,i)==('defeat',2) else 28 if (name,i)==('defeat',3) else 0)-(8 if name in('enter','fly') and i<3 else 0); th=math.radians(tt); vx,vy=(2,15 if not detached else 6)
    ax=c[0]+vx*math.cos(th)-vy*math.sin(th); ay=c[1]+vx*math.sin(th)+vy*math.cos(th)
    R=70; big=Image.new('RGBA',(2*R*4,2*R*4)); s4=santa.resize((santa.width*4,santa.height*4),Image.BICUBIC); big.paste(s4,(round((R-ANCH[0])*4),round((R-ANCH[1])*4)))
    big=big.rotate(-tt,Image.BICUBIC,center=(R*4,R*4))
    L=Image.new('RGBA',res.size); rx,ry=round(ax-R),round(ay-R); pat=big.resize((2*R,2*R),Image.LANCZOS)
    L.paste(pat,(rx,ry)); res.alpha_composite(L)
    top=pat.getbbox()[1]+ry
    return res,(round(sc,2),t,tuple(round(v) for v in c),top)
DST=os.path.join(ROOT,'festive-foul-owl')
for n,v in A.items():
    O=Image.new('RGBA',(W*v['frameCount'],H))
    for i,a in enumerate(frames[n]): O.paste(fest(a,n,i)[0],(i*W,0))
    O.save(os.path.join(DST,n+'.png'))
idle=Image.open(os.path.join(DST,'idle.png')).crop((0,0,W,H)); idle.save(os.path.join(DST,'boss.png'))
bb=idle.getbbox(); side=HEAD; cx=HEAD_X
face=idle.crop((cx-side//2,bb[1],cx-side//2+side,bb[1]+side))
face.resize((95,95),Image.LANCZOS).save(os.path.join(DST,'portrait.png'))
face.resize((32,32),Image.LANCZOS).save(os.path.join(DST,'quest-icon.png'))
# The catalog: Foul Owl's own, on a ladder of twelve for a level-20 farm (owner, 2026-12-11).
# The stage, the music and the badge stay his: those paths step across into his folder.
cat=json.load(open(d+'catalog.json'))
for k in ('reconstructed','copied'): cat.pop(k,None)
across=lambda p:'../foul-owl/'+p
for a in cat['levelAssets']: a['sprite']=across(a['sprite'])
for l in cat['loot']: l['sprite']=across(l['sprite'])
# His pet is his own: the Tame Foul Owl in a Santa hat (owner, 2026-12-16; tools/santa_owl_pet.py),
# so it is not the regular Foul Owl's pet and owning one never blocks the other.
for l in cat['loot']:
  if l.get('stageActor')=='foulowlpetActor':
    l.update(name='Tame Festive Foul Owl',stageActor='foulowlpetSantaActor',sprite='../../pets/portraits/foulowlpetSantaActor.png')
for k in ('music','punchSfx','lootIcon'): cat[k]=across(cat[k])
cat.update(id='festive-foul-owl',sourceId=104,name='Festive Foul Owl',baseHp=1250,
  multipliers=[2,4,8,13,20,30,42,58,78,104,135,170],maxLevel=12,
  damageMultipliers=[1,1,1,1,1,1,1.5,2,2.5,3,3.5,4],questIds=['20100','20101'],
  introText='Festive Foul Owl is here',successText='You beat Festive Foul Owl! Keep growing Holly and he will be back.',
  failedText='Festive Foul Owl beat you')
cat['unitStats']['str']=2
json.dump(cat,open(os.path.join(DST,'catalog.json'),'w',newline='\n'),indent=2); 
