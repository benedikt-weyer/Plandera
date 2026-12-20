import json, subprocess, sys
SL="#3d4952"; BL="#009be5"; WH="#ffffff"; LG="#d5dce2"; SL2="#5f6d78"
def fill(c): return [{"command":"paint.setFill","params":{"color":c}},{"command":"paint.setStroke","params":{"none":True}}]
def strk(c,w,cap="round",join="round"): return [{"command":"paint.setFill","params":{"none":True}},{"command":"paint.setStroke","params":{"color":c}},{"command":"stroke.set","params":{"weight":w,"cap":cap,"join":join}}]
def name(n): return [{"command":"object.setProps","params":{"name":n}}]
def rect(x,y,w,h,r=0): return [{"command":"shape.rectangle","params":{"x":x,"y":y,"width":w,"height":h,"radius":r}}]
def circ(cx,cy,r): return [{"command":"shape.ellipse","params":{"x":cx-r,"y":cy-r,"width":2*r,"height":2*r}}]
def path(d): return [{"command":"path.create","params":{"d":d}}]
def poly(pts): return [{"command":"path.create","params":{"anchors":[{"x":x,"y":y} for x,y in pts],"closed":False}}]
def unite_all(): return [{"command":"select.all","params":{}},{"command":"object.pathfinder.unite","params":{}}]
def body(): return rect(0,44,440,392,46)+rect(74,0,48,80,24)+rect(318,0,48,80,24)+unite_all()+fill(SL)+name("Calendar")
D={}
# 1 folded page
D["01-folded-page"]=(rect(0,44,440,392,46)+rect(74,0,48,80,24)+rect(318,0,48,80,24)+unite_all()
  +path("M456 300 L456 456 L300 456 Z")+[{"command":"select.all","params":{}},{"command":"object.pathfinder.minusFront","params":{}}]+fill(SL)+name("Calendar")
  +path("M44 124 L396 124 Q404 124 404 132 L404 300 L304 400 L44 400 Q36 400 36 392 L36 132 Q36 124 44 124 Z")+fill(WH)+name("Page")
  +path("M440 316 L330 316 Q320 316 320 326 L320 436 Z")+fill(SL2)+name("Fold")
  +circ(196,256,104)+fill(BL)+name("Badge")+poly([(146,254),(181,290),(250,214)])+strk(WH,27)+name("Check"))
# 2 day grid
g=[]
for j in range(3):
  for i in range(4):
    x=60+i*84; y=148+j*80
    if (i,j)==(2,1): g+=rect(x-6,y-6,80,76,16)+fill(BL)+name("Today")+poly([(x+19,y+33),(x+31,y+46),(x+51,y+22)])+strk(WH,11)+name("Check")
    else: g+=rect(x,y,68,64,12)+fill(LG)+name(f"Day {j*4+i+1}")
D["02-day-grid"]=body()+rect(36,124,368,276,8)+fill(WH)+name("Page")+g
# 3 shield
D["03-shield"]=(path("M220 24 L396 84 L396 206 C396 314 322 388 220 420 C118 388 44 314 44 206 L44 84 Z")+fill(SL)+name("Shield")
  +path("M220 72 L352 117 L352 208 C352 290 298 346 220 374 C142 346 88 290 88 208 L88 117 Z")+fill(WH)+name("Inner")
  +poly([(150,220),(202,272),(296,172)])+strk(BL,42)+name("Check"))
# 4 P monogram
D["04-p-monogram"]=(circ(250,176,136)+fill(BL)+name("Bowl")+rect(70,40,84,360,42)+fill(SL)+name("Stem")
  +poly([(206,178),(240,212),(304,140)])+strk(WH,30)+name("Check"))
# 5 todo list
t=[]
for k,y in enumerate([174,262,350]):
  if k<2: t+=circ(100,y,30)+fill(BL)+name(f"Done {k+1}")+poly([(86,y+1),(97,y+12),(115,y-10)])+strk(WH,9)+name(f"Tick {k+1}")
  else: t+=circ(100,y,27)+strk(LG,8)+name("Open")
  t+=rect(152,y-12,[210,170,190][k],24,12)+fill(LG)+name(f"Task {k+1}")
D["05-todo-list"]=body()+rect(36,124,368,276,8)+fill(WH)+name("Page")+t
# 6 clock
D["06-clock-check"]=(circ(220,220,212)+fill(SL)+name("Rim")+circ(220,220,174)+fill(WH)+name("Face")
  +rect(210,62,20,40,10)+fill(SL)+rect(210,338,20,40,10)+fill(SL)+rect(62,210,40,20,10)+fill(SL)+rect(338,210,40,20,10)+fill(SL)
  +poly([(150,226),(200,276),(296,168)])+strk(BL,44)+name("Check"))
# 7 app tile
D["07-app-tile"]=(rect(0,0,440,440,100)+fill(BL)+name("Tile")+rect(92,116,256,232,40)+strk(WH,28)+name("Calendar")
  +poly([(160,84),(160,136)])+strk(WH,28)+poly([(280,84),(280,136)])+strk(WH,28)
  +poly([(170,244),(206,280),(272,212)])+strk(WH,28)+name("Check"))
# 8 line icon
D["08-line-icon"]=(rect(40,76,360,324,58)+strk(SL,32)+name("Calendar")+poly([(140,36),(140,112)])+strk(SL,32)+poly([(300,36),(300,112)])+strk(SL,32)
  +poly([(40,166),(400,166)])+strk(SL,32,"butt")+name("Header")+poly([(158,280),(204,324),(290,232)])+strk(BL,36)+name("Check"))
only=sys.argv[1:]
for k,steps in D.items():
  if only and k not in only: continue
  s=[{"command":"file.new","params":{"name":"Plandera "+k,"width":440,"height":440,"units":"Pixels","colorMode":"rgb"}}]+steps+[{"command":"select.none","params":{}}]
  json.dump(s,open(k+".json","w"))
  r=subprocess.run(["vectorcraft-cli","run","--commands",k+".json","--export",k+".vectorcraft","--export",k+".svg"],capture_output=True,text=True)
  bad=[l for l in r.stdout.splitlines() if '"error"' in l]
  print(k, "rc",r.returncode, bad[:2], r.stderr[-300:] if r.returncode else "")
  subprocess.run(["vectorcraft-cli","convert",k+".vectorcraft",k+".png","--scale",str(220/440)],capture_output=True)
