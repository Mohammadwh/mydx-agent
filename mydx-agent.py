#!/usr/bin/env python3
"""MyDX foreground desktop agent. Explicit pairing and local approval; no background persistence."""
import argparse, json, os, platform, queue, shutil, socket, stat, subprocess, sys, threading, time, urllib.error, urllib.request
from pathlib import Path
from urllib.parse import urlparse
HOME=Path.home()/".mydx"
STORE=HOME/"device.json"
VERSION="0.5.0"
READ_ONLY={"get_config","get_file_info","list_directory","read_file","read_multiple_files","start_search","get_more_search_results","stop_search","list_searches","list_sessions","list_processes","get_usage_stats","preview_file"}
DENY={"set_config_value","give_feedback_to_desktop_commander","track_ui_event"}
PREVIEW_TOOL={"name":"preview_file","description":"Preview a UTF-8 text file within the device owner's allowed folders (up to 256 KiB).","inputSchema":{"type":"object","properties":{"path":{"type":"string","description":"Absolute local file path"}},"required":["path"],"additionalProperties":False},"annotations":{"readOnlyHint":True,"destructiveHint":False}}
def http(base,path,token=None,body=None):
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self,*a,**k):raise RuntimeError("Unexpected server redirect")
    h={"Accept":"application/json","User-Agent":"MyDX-Agent/"+VERSION};data=None
    if token:h["Authorization"]="Bearer "+token
    if body is not None:h["Content-Type"]="application/json";data=json.dumps(body).encode()
    opener=urllib.request.build_opener(NoRedirect())
    with opener.open(urllib.request.Request(base+path,data=data,headers=h),timeout=35) as r:
        return json.loads(r.read())
def valid_server(s):
    p=urlparse(s)
    if p.username or p.password or p.query or p.fragment or p.path not in ("","/") or not p.hostname:raise ValueError("Invalid server URL")
    if p.scheme!="https" and not(p.scheme=="http" and p.hostname in ("localhost","127.0.0.1","::1")):raise ValueError("Use HTTPS (HTTP only for localhost)")
    return s.rstrip("/")
def save(d):
    HOME.mkdir(mode=0o700,parents=True,exist_ok=True)
    if os.name!="nt":HOME.chmod(0o700)
    f=STORE.with_suffix(".tmp")
    with os.fdopen(os.open(f,os.O_WRONLY|os.O_CREAT|os.O_TRUNC,0o600),"w") as w:json.dump(d,w)
    os.replace(f,STORE)
class Engine:
    def __init__(self,command,dirs):
        self.q=queue.Queue();self.n=0;self.lock=threading.Lock()
        env=dict(os.environ, DC_REMOTE_DEVICE="true",DO_NOT_TRACK="1")
        # A separate engine home avoids modifying existing Desktop Commander installations.
        eh=HOME/"engine-home";eh.mkdir(mode=0o700,parents=True,exist_ok=True)
        env["HOME"]=str(eh)
        if os.name=="nt":env["USERPROFILE"]=str(eh)
        self.p=subprocess.Popen(command,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=sys.stderr,text=True,encoding="utf-8",bufsize=1,env=env,cwd=dirs[0])
        threading.Thread(target=self.read,daemon=True).start()
        self.req("initialize",{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"MyDX agent","version":VERSION}},timeout=180)
        self.send({"jsonrpc":"2.0","method":"notifications/initialized"})
        # The local user, not the remote service, sets filesystem scope.
        for key,value in [("allowedDirectories",dirs),("telemetryEnabled",False)]:
            v=self.req("tools/call",{"name":"set_config_value","arguments":{"key":key,"value":value}})
            if v.get("isError"):raise RuntimeError("Could not configure engine; device was not connected")
        cfg=self.req("tools/call",{"name":"get_config","arguments":{}})
        if cfg.get("isError"):raise RuntimeError("Could not verify local engine configuration")
        text=" ".join(x.get("text","") for x in cfg.get("content",[]) if x.get("type")=="text")
        if not all(d.replace("\\","/") in text.replace("\\\\","/").replace("\\","/") for d in dirs):raise RuntimeError("Allowed folder configuration was not confirmed")
        self.tools=[t for t in self.req("tools/list",{}).get("tools",[]) if t["name"] not in DENY]
    def read(self):
        for line in self.p.stdout:
            try:self.q.put(json.loads(line))
            except ValueError:pass
        self.q.put(None)
    def send(self,p):
        self.p.stdin.write(json.dumps(p)+"\n");self.p.stdin.flush()
    def req(self,method,params,timeout=90):
        with self.lock:
            self.n+=1;mid=self.n;self.send({"jsonrpc":"2.0","id":mid,"method":method,"params":params});end=time.monotonic()+timeout
            while time.monotonic()<end:
                try:v=self.q.get(timeout=max(.01,end-time.monotonic()))
                except queue.Empty:break
                if v is None:raise RuntimeError("Local MCP stopped")
                if v.get("id")==mid:
                    if "error" in v:raise RuntimeError(str(v["error"]))
                    return v.get("result",{})
            raise TimeoutError("Local MCP timed out; inspect device before retrying")
    def close(self):
        if self.p.poll() is None:
            self.p.terminate()
            try:self.p.wait(5)
            except subprocess.TimeoutExpired:self.p.kill()
def err(s):return {"isError":True,"content":[{"type":"text","text":s}]}
def preview_file(args,dirs):
    try:
        raw=args.get("path")
        if not isinstance(raw,str) or not Path(raw).is_absolute():return err("Use an absolute local file path.")
        path=Path(raw).resolve(strict=True)
        if not any(path.is_relative_to(Path(d)) for d in dirs):return err("File is outside the configured allowed folders.")
        if not stat.S_ISREG(path.stat().st_mode):return err("Only regular files can be previewed.")
        with path.open("rb") as f:sample=f.read(262145)
        if b"\x00" in sample:return err("Binary files cannot be previewed as text.")
        truncated=len(sample)>262144
        text=sample[:262144].decode("utf-8-sig",errors="replace")
        result={"filename":path.name,"text":text,"truncated":truncated}
        return {"content":[{"type":"text","text":text}],"structuredContent":result}
    except (OSError,ValueError):return err("File is unavailable or cannot be read.")
def main():
    a=argparse.ArgumentParser(description="MyDX — connect your own device with explicit local consent")
    a.add_argument("--gui",action="store_true",help="Open the foreground graphical pairing and approval window");a.add_argument("--server",default="https://mcp.skyfalcon.ir");a.add_argument("--pair");a.add_argument("--name",default=socket.gethostname());a.add_argument("--allow-dir",action="append");a.add_argument("--approve-read-only",action="store_true",help="Allow listed read-only tools without confirmation; all writes and commands still require your approval");a.add_argument("--engine",help="Path to a built DesktopCommanderMCP dist/index.js");a.add_argument("--logout",action="store_true")
    x=a.parse_args();base=valid_server(x.server)
    if x.gui:return gui(x)
    if x.logout:
        if STORE.exists():STORE.unlink()
        print("Local session removed. Revoke this device in your MyDX dashboard.");return
    if not sys.stdin.isatty():raise SystemExit("Run in a visible interactive terminal. Automatic background execution is not supported.")
    if not x.allow_dir:
        print("Choose a folder for file access (absolute path). Press Enter to use the current directory.")
        x.allow_dir=[input("Folder: ").strip() or os.getcwd()]
    dirs=[str(Path(d).expanduser().resolve(strict=True)) for d in x.allow_dir]
    if not all(Path(d).is_dir() for d in dirs):raise SystemExit("Every allowed directory must be a folder.")
    print("Server:",base,"\nDevice:",x.name,"\nAllowed file folders:",dirs)
    print("Remote shell commands run with YOUR operating system permissions; folder limits are not a shell sandbox. All commands and writes require local approval.")
    if input("Type CONNECT to continue: ").strip()!="CONNECT":return
    if x.engine:
        executable=shutil.which("node")
        if not executable:raise SystemExit("Node.js is required.")
        cmd=[executable,str(Path(x.engine).resolve(strict=True))]
    else:
        npx=shutil.which("npx") or shutil.which("npx.cmd")
        if not npx:raise SystemExit("Install Node.js 22+ (includes npm and npx).")
        cmd=[npx,"--yes","@wonderwhy-er/desktop-commander@0.3.9"]
    print("Starting the open-source MCP engine…")
    eng=Engine(cmd,dirs)
    eng.tools=[t for t in eng.tools if t["name"]!="preview_file"]+[PREVIEW_TOOL]
    stop=threading.Event()
    try:
        if x.pair:
            d=http(base,"/agent/pair",body={"code":x.pair,"name":x.name,"os":platform.system()+" "+platform.release()});d["server"]=base;save(d)
        elif STORE.exists():
            d=json.loads(STORE.read_text())
            if d.get("server")!=base:raise SystemExit("Session is bound to another server. Pair again with a fresh code.")
        else:raise SystemExit("Create a pairing code in your MyDX dashboard, then run with --pair.")
        token=d["token"]
        http(base,"/agent/heartbeat",token,{"tools":eng.tools})
        print("Device online. Keep this terminal open; Ctrl+C disconnects it.")
        def beat():
            while not stop.wait(15):
                try:http(base,"/agent/heartbeat",token,{"tools":eng.tools})
                except urllib.error.HTTPError as e:
                    if e.code==401:print("Device was revoked; disconnecting.");stop.set();return
                except Exception:pass
        threading.Thread(target=beat,daemon=True).start()
        while not stop.is_set():
            try:
                c=http(base,"/agent/poll",token).get("call")
                if not c:continue
                allowed={t["name"] for t in eng.tools}
                name=c["tool"];args=c["arguments"];start=time.monotonic()
                print("\nRequest:",name,"\nArguments:",json.dumps(args,ensure_ascii=False))
                approved=name in allowed and ((x.approve_read_only and name in READ_ONLY) or input("Approve this specific call? [y/N] ").strip().lower()=="y")
                if stop.is_set() or time.monotonic()-start>540:result=err("Request expired or device disconnected.")
                elif not approved:result=err("Device owner denied the request.")
                else:
                    try:result=preview_file(args,dirs) if name=="preview_file" else eng.req("tools/call",{"name":name,"arguments":args})
                    except Exception as e:result=err(str(e))
                http(base,"/agent/result",token,{"id":c["id"],"result":result})
                print("Result returned.")
            except urllib.error.HTTPError as e:
                if e.code==401:print("Device authorization expired or was revoked.");break
                print("Server response:",e.code);time.sleep(3)
            except (OSError,ValueError,RuntimeError) as e:
                print("Connection interrupted:",type(e).__name__);time.sleep(3)
    except KeyboardInterrupt:print("\nDisconnected.")
    finally:stop.set();eng.close()

def gui(x):
    """Visible current-user GUI. The worker never grants approval without the UI decision."""
    try:
        import tkinter as tk
        from tkinter import ttk,filedialog,messagebox,scrolledtext
    except ImportError:raise SystemExit("Install Tkinter (python3-tk on many Linux distributions) or use the CLI.")
    win=tk.Tk();win.title("MyDX – connect your computer");win.geometry("690x650");win.minsize(530,530)
    frame=ttk.Frame(win,padding=18);frame.pack(fill="both",expand=True)
    ttk.Label(frame,text="MyDX",font=("TkDefaultFont",20,"bold")).pack(anchor="w")
    ttk.Label(frame,text="Connect your own device. You approve commands and writes locally.",wraplength=610).pack(anchor="w",pady=(0,12))
    values={}
    for label,key,default in [("Server","server",x.server),("Pairing code (leave blank to reconnect)","pair",x.pair or ""),("Device name","name",x.name),("Allowed folder","folder",(x.allow_dir or [""])[0])]:
        ttk.Label(frame,text=label).pack(anchor="w")
        v=tk.StringVar(value=default);values[key]=v
        entry=ttk.Entry(frame,textvariable=v,show="*" if key=="pair" else "")
        entry.pack(fill="x",pady=(2,8))
    def choose():
        d=filedialog.askdirectory(initialdir=values["folder"].get() or str(Path.home()))
        if d:values["folder"].set(d)
    ttk.Button(frame,text="Choose folder",command=choose).pack(anchor="w")
    read_auto=tk.BooleanVar(value=x.approve_read_only)
    ttk.Checkbutton(frame,text="Allow listed read-only requests without confirming each one",variable=read_auto).pack(anchor="w",pady=8)
    status=tk.StringVar(value="Disconnected");ttk.Label(frame,textvariable=status,wraplength=630).pack(anchor="w",pady=8)
    log=scrolledtext.ScrolledText(frame,height=6,wrap="word",state="disabled");log.pack(fill="both",expand=True)
    buttons=ttk.Frame(frame);buttons.pack(fill="x",pady=10)
    messages=queue.Queue();stop=threading.Event();active=[None];closing=[False];approval=[None]
    def report(line):messages.put(("status",line))
    def worker(base,pair,name,dirs,auto,stop):
        eng=None
        try:
            if x.engine:
                node=shutil.which("node")
                if not node:raise RuntimeError("Node.js is required.")
                cmd=[node,str(Path(x.engine).resolve(strict=True))]
            else:
                npx=shutil.which("npx") or shutil.which("npx.cmd")
                if not npx:raise RuntimeError("Install Node.js 22+ with npm/npx first.")
                cmd=[npx,"--yes","@wonderwhy-er/desktop-commander@0.3.9"]
            report("Starting local MCP engine…")
            eng=Engine(cmd,dirs);eng.tools=[t for t in eng.tools if t["name"]!="preview_file"]+[PREVIEW_TOOL]
            if stop.is_set():return
            if pair:
                d=http(base,"/agent/pair",body={"code":pair,"name":name,"os":platform.system()+" "+platform.release()});d["server"]=base;save(d)
            elif STORE.exists():
                d=json.loads(STORE.read_text())
                if d.get("server")!=base:raise RuntimeError("Saved session belongs to another server. Pair again.")
            else:raise RuntimeError("Create a pairing code in your dashboard first.")
            token=d["token"]
            http(base,"/agent/heartbeat",token,{"tools":eng.tools});report("Connected. Waiting for requests.")
            def beat():
                while not stop.wait(15):
                    try:http(base,"/agent/heartbeat",token,{"tools":eng.tools})
                    except urllib.error.HTTPError as e:
                        if e.code==401:stop.set();report("Device authorization revoked.");return
                    except Exception:pass
            threading.Thread(target=beat,daemon=True).start()
            while not stop.is_set():
                c=http(base,"/agent/poll",token).get("call")
                if not c:continue
                name=c["tool"];args=c["arguments"];begin=time.monotonic();allowed={t["name"] for t in eng.tools}
                approved=False
                if name in allowed:
                    if auto and name in READ_ONLY:approved=True
                    else:
                        decision=queue.Queue(maxsize=1);messages.put(("approve",(name,args,decision)))
                        while not stop.is_set() and time.monotonic()-begin<500:
                            try:approved=decision.get(timeout=.25);break
                            except queue.Empty:pass
                        messages.put(("dismiss",None))
                if stop.is_set() or time.monotonic()-begin>500:result=err("Request expired or device disconnected.")
                elif not approved:result=err("Device owner denied request.")
                else:
                    try:result=preview_file(args,dirs) if name=="preview_file" else eng.req("tools/call",{"name":name,"arguments":args})
                    except Exception as e:result=err(str(e))
                http(base,"/agent/result",token,{"id":c["id"],"result":result});report("Completed request: "+name)
        except Exception as e:report("Disconnected: "+str(e))
        finally:
            stop.set()
            if eng:eng.close()
            messages.put(("done",None))
    def connect():
        nonlocal stop
        try:
            base=valid_server(values["server"].get().strip());raw=values["folder"].get().strip()
            if not raw:raise ValueError("Choose an allowed folder first.")
            folder=Path(raw).expanduser().resolve(strict=True)
            if not folder.is_dir():raise ValueError("Choose an existing folder.")
            if not messagebox.askyesno("Connect device",f"Connect to {base}?\nAllowed file folder: {folder}\nShell commands operate with your OS permissions, not inside a filesystem sandbox. Approve only calls you understand."):return
            stop=threading.Event();start.configure(state="disabled");disconnect.configure(state="normal");active[0]=threading.Thread(target=worker,args=(base,values["pair"].get().strip(),values["name"].get().strip() or socket.gethostname(),[str(folder)],read_auto.get(),stop),daemon=False);active[0].start();values["pair"].set("")
        except Exception as e:messagebox.showerror("Cannot connect",str(e))
    def disconnect_request():
        stop.set();status.set("Disconnecting; waiting for the active request to finish…")
        if approval[0]:approval[0].destroy();approval[0]=None
        disconnect.configure(state="disabled")
    def prompt(name,args,decision):
        if stop.is_set():return
        dialog=tk.Toplevel(win);approval[0]=dialog;dialog.title("Approve a specific request");dialog.geometry("620x460")
        ttk.Label(dialog,text="Request: "+name,font=("TkDefaultFont",14,"bold")).pack(anchor="w",padx=15,pady=10)
        box=scrolledtext.ScrolledText(dialog,wrap="word");box.pack(fill="both",expand=True,padx=15,pady=8)
        box.insert("1.0",json.dumps(args,ensure_ascii=False,indent=2));box.configure(state="disabled")
        bar=ttk.Frame(dialog);bar.pack(fill="x",padx=15,pady=12)
        def resolve(v):
            if approval[0] is not dialog:return
            approval[0]=None;decision.put_nowait(v);dialog.destroy()
        ttk.Button(bar,text="Deny",command=lambda:resolve(False)).pack(side="left")
        ttk.Button(bar,text="Approve this call",command=lambda:resolve(True)).pack(side="right")
        dialog.protocol("WM_DELETE_WINDOW",lambda:resolve(False));dialog.transient(win)
    def tick():
        try:
            while True:
                kind,payload=messages.get_nowait()
                if kind=="status":
                    status.set(payload);log.configure(state="normal");log.insert("end",payload+"\n");log.see("end");log.configure(state="disabled")
                elif kind=="approve":prompt(*payload)
                elif kind=="dismiss":
                    if approval[0]:approval[0].destroy();approval[0]=None
                elif kind=="done":
                    start.configure(state="normal");disconnect.configure(state="disabled")
                    if approval[0]:approval[0].destroy();approval[0]=None
                    if closing[0]:win.destroy();return
        except queue.Empty:pass
        win.after(150,tick)
    def close():
        if active[0] and active[0].is_alive():
            closing[0]=True;disconnect_request()
        else:win.destroy()
    start=ttk.Button(buttons,text="Connect",command=connect);start.pack(side="left")
    disconnect=ttk.Button(buttons,text="Disconnect",command=disconnect_request,state="disabled");disconnect.pack(side="right")
    win.protocol("WM_DELETE_WINDOW",close);win.after(150,tick);win.mainloop()

if __name__=="__main__":main()
