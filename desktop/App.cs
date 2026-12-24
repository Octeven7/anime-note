using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Drawing;
using System.Windows.Forms;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using System.Threading.Tasks;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

class App : Form {
    const string Local="https://dango.invalid/", Origin="https://dangonote.com/";
    static readonly string Root=AppDomain.CurrentDomain.BaseDirectory;
    #if SMOKE
    static readonly string Profile=Path.Combine(Root,"profile-"+Guid.NewGuid());
#else
    static readonly string Profile=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"DangoPotPlayer");
    #endif
    static readonly HttpClient Client=new HttpClient(new HttpClientHandler{AllowAutoRedirect=false,UseCookies=false}){Timeout=TimeSpan.FromSeconds(10)};
    // One import can carry 25 JPEG data URLs of up to 512,000 characters each.
    readonly JavaScriptSerializer json=new JavaScriptSerializer{MaxJsonLength=16*1024*1024};
    readonly Player player=new Player();
    readonly Timer poll=new Timer{Interval=1100};
    readonly WebView2 panel=new WebView2{Dock=DockStyle.Fill};

    CoreWebView2Environment env;
    int hotkey, hotMods, hotCode;
    bool fullHD;
    string shortcut, last;
    bool listening, capturing, nearEnd, mini, pinBeforeMini;
    float scale=1;
    Rectangle fullBounds;
    Point? miniAt;
    static readonly string BoundsFile=Path.Combine(Profile,"window.txt");
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr h,int id,int mods,int code);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr h,int id);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool ReleaseCapture();
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h,int msg,int w,int l);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("gdi32.dll")] static extern IntPtr CreateRoundRectRgn(int l,int t,int r,int b,int w,int h);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
    [STAThread] static void Main(string[] args){
        bool first;
        // A running client locks the files an update is replacing. Leave at once and let the
        // installer open the new version when it is done.
        if(args.Length==1 && args[0]=="/updated") {
            // Started by the installer itself, which is just closing.
            for(int n=0;n<80 && Exists(UpdateMutex);n++) System.Threading.Thread.Sleep(100);
        } else if(Updating()) return;
        App app;
        System.Threading.Mutex handoff=null;
        System.Threading.EventWaitHandle reopen=null;
        using(var mutex=new System.Threading.Mutex(true,"Local\\DangoPotPlayer",out first)){
            if(!first) { MessageBox.Show("团子陪看已在运行"); return; }
            System.Net.ServicePointManager.SecurityProtocol=System.Net.SecurityProtocolType.Tls12;
            SetProcessDPIAware();
            Application.EnableVisualStyles();
            app=new App();
            Application.Run(app);
            // Taken before the instance mutex is released, so a client opened right now
            // cannot start first and block the installer.
            if(!app.shutdown && app.updater.Pending(app.relaunch)){
                reopen=new System.Threading.EventWaitHandle(false,System.Threading.EventResetMode.ManualReset,ReopenEvent);
                handoff=new System.Threading.Mutex(false,UpdateMutex);
            }
        }
        if(handoff!=null){ app.updater.Install(app.relaunch); GC.KeepAlive(handoff); GC.KeepAlive(reopen); }
    }
    const string UpdateMutex="Local\\DangoPotPlayerUpdating";
    const string ReopenEvent="Local\\DangoPotPlayerReopen";
    static bool Exists(string name){
        System.Threading.Mutex mutex;
        if(!System.Threading.Mutex.TryOpenExisting(name,out mutex)) return false;
        mutex.Dispose(); return true;
    }
    static bool Updating(){
        if(!Exists(UpdateMutex)) return false;
        System.Threading.EventWaitHandle reopen;
        if(System.Threading.EventWaitHandle.TryOpenExisting(ReopenEvent,out reopen)) using(reopen) reopen.Set();
        return true;
    }
    readonly Updater updater;
    readonly Timer updateTimer=new Timer{Interval=6*60*60*1000};
    bool relaunch, shutdown;
    App(){
        Text="团子陪看 "+Build.Version+(Origin.StartsWith("http://127.",StringComparison.Ordinal)?" 本地验收版":"")+" · PotPlayer";
        updater=new Updater(Origin,Profile,"Local\\DangoPotPlayerTaken",Send);
        updateTimer.Tick+=delegate { if(updater.Allowed) { var _=updater.Check(false); } };
        using(var logo=new Bitmap(Path.Combine(Root,"ui/dango-128.png"))) Icon=Icon.FromHandle(logo.GetHicon());
        using(var g=CreateGraphics()) scale=g.DpiX/96f;
        var area=Screen.PrimaryScreen.WorkingArea;
        ClientSize=new Size(Math.Min((int)(960*scale),area.Width-40), Math.Min((int)(600*scale),area.Height-40));
        MinimumSize=new Size((int)(720*scale),(int)(480*scale));
        StartPosition=FormStartPosition.CenterScreen;
        LoadWindow();
        Controls.Add(panel);
        Shown+=async delegate {
            try {
                env=await CoreWebView2Environment.CreateAsync(null,Profile);
                await panel.EnsureCoreWebView2Async(env);
                var core=panel.CoreWebView2;
                core.SetVirtualHostNameToFolderMapping("dango.invalid",Path.Combine(Root,"ui"),CoreWebView2HostResourceAccessKind.Deny);
                core.NavigationStarting+=(s,e)=>e.Cancel=!e.Uri.StartsWith(Local+"index.html",StringComparison.Ordinal);
                core.NewWindowRequested+=(s,e)=>e.Handled=true;
                core.WebMessageReceived+=PanelMessage;
                core.Navigate(Local+"index.html");
                poll.Tick+=delegate { Inspect(false); if(hotkey==0 && wantCode!=0) Retry(); };
            } catch(Exception e){ MessageBox.Show(e.Message,Text); Close(); }
        };
        FormClosing+=delegate { SaveWindow(); };
        FormClosed+=(s,e)=>{ shutdown=e.CloseReason==CloseReason.WindowsShutDown; updateTimer.Stop(); poll.Stop(); if(hotkey!=0) UnregisterHotKey(Handle,hotkey); };

    }
    void Send(object data){
        if(!panel.IsDisposed && panel.CoreWebView2!=null && panel.CoreWebView2.Source.StartsWith(Local,StringComparison.Ordinal))
            panel.CoreWebView2.PostWebMessageAsJson(json.Serialize(data));
    }
    void Inspect(bool force){
        player.Poll(Handle);
        var key=player.Identity ?? (player.Running?"idle":"off");
        if(force || key!=last) Send(new{type="player",running=player.Running,name=player.Name,playback=player.Identity,shortcut});
        if(nearEnd && key!=last && player.Running) Send(new{type="ended",previous=last});
        nearEnd=player.Identity!=null && player.Time>=player.Duration-1600 && player.Duration>3000;
        last=key;
    }
    void Bind(int mods,int code){
        if(mods<1 || mods>7 || !(code>=65 && code<=90 || code>=48 && code<=57 || code>=112 && code<=123)) { Send(new{type="error",error="快捷键不支持"}); return; }
        var label=((mods&2)>0?"Ctrl+":"")+((mods&1)>0?"Alt+":"")+((mods&4)>0?"Shift+":"")+(code<112?((char)code).ToString():((Keys)code).ToString());
        if(label!=shortcut){
            int next=hotkey==1?2:1;
            if(!RegisterHotKey(Handle,next,mods|0x4000,code)){
                if(hotkey==0){
                    wantMods=mods; wantCode=code;
                    if(OtherClient()) { Send(new{type="error",kind="otherClient",error=""}); return; }
                }
                Send(new{type="error",error="快捷键被占用，请换一组"}); return;
            }
            if(hotkey!=0) UnregisterHotKey(Handle,hotkey);
            hotkey=next; shortcut=label; hotMods=mods; hotCode=code;
        }
        Send(new{type="bound",mods,code,shortcut});
    }
    // The saved shortcut was taken at startup, usually by another 团子陪看. Pick it up once free.
    int wantMods, wantCode;
    void Retry(){
        if(!RegisterHotKey(Handle,1,wantMods|0x4000,wantCode)) return;
        UnregisterHotKey(Handle,1);
        Bind(wantMods,wantCode);
    }
    static bool OtherClient(){
        bool found=false;
        int self=System.Diagnostics.Process.GetCurrentProcess().Id;
        foreach(var p in System.Diagnostics.Process.GetProcessesByName("Dango")) using(p) if(p.Id!=self) found=true;
        return found;
    }
    // Re-register the global hotkey if WinForms recreates the window handle (border style changes).
    protected override void OnHandleCreated(EventArgs e){
        base.OnHandleCreated(e);
        if(hotkey!=0 && !RegisterHotKey(Handle,hotkey,hotMods|0x4000,hotCode)){
            hotkey=0; shortcut=null; wantMods=hotMods; wantCode=hotCode;
            BeginInvoke(new Action(()=>{ Inspect(true); Send(new{type="error",kind="hotkey",error="快捷键被占用，请换一组"}); }));
        }
    }
    // The page scale can differ from the system DPI (another monitor, larger text). Sizes based
    // on the DPI alone let the window shrink below what the page needs.
    bool savedWindow;
    void Rescale(float value){
        if(!(value>=0.75f && value<=4f) || Math.Abs(value-scale)<0.01f) return;
        scale=value;
        if(mini) return;
        var area=Screen.FromControl(this).WorkingArea;
        MinimumSize=new Size(Math.Min((int)(720*scale),area.Width),Math.Min((int)(480*scale),area.Height));
        if(WindowState!=FormWindowState.Normal) return;
        if(!savedWindow){
            ClientSize=new Size(Math.Min((int)(960*scale),area.Width-40),Math.Min((int)(600*scale),area.Height-40));
            Location=new Point(area.Left+(area.Width-Width)/2,area.Top+(area.Height-Height)/2);
            savedWindow=true;
        }
        Bounds=Fit(Bounds,area);
    }
    static Rectangle Fit(Rectangle rect,Rectangle area){
        rect.Width=Math.Min(area.Width,rect.Width);
        rect.Height=Math.Min(area.Height,rect.Height);
        rect.X=Math.Max(area.Left,Math.Min(rect.X,area.Right-rect.Width));
        rect.Y=Math.Max(area.Top,Math.Min(rect.Y,area.Bottom-rect.Height));
        return rect;
    }
    void LoadWindow(){
        try {
            var v=File.ReadAllText(BoundsFile).Split(',');
            var r=new Rectangle(int.Parse(v[0]),int.Parse(v[1]),int.Parse(v[2]),int.Parse(v[3]));
            foreach(var screen in Screen.AllScreens) if(screen.WorkingArea.IntersectsWith(r)) {
                StartPosition=FormStartPosition.Manual; Bounds=Fit(r,screen.WorkingArea); savedWindow=true; return;
            }
        } catch(Exception) {}
    }
    void SaveWindow(){
        var r=mini?fullBounds:(WindowState==FormWindowState.Normal?Bounds:RestoreBounds);
        try { Directory.CreateDirectory(Profile); File.WriteAllText(BoundsFile,r.X+","+r.Y+","+r.Width+","+r.Height); } catch(Exception) {}
    }
    int miniRadius=18;
    bool miniPill;
    void Round(){
        // 药丸形直接用窗口实际高度做圆角直径，和网页里的 999px 圆角一致
        int r=miniPill?Height:(int)Math.Round(2*miniRadius*scale);
        var handle=CreateRoundRectRgn(0,0,Width+1,Height+1,r,r);
        if(handle==IntPtr.Zero) return;
        try { Region=Region.FromHrgn(handle); }
        finally { DeleteObject(handle); }
    }
    void Mode(string mode,int width,int height,int radius){
        if(mode=="mini"){
            miniRadius=Math.Max(0,Math.Min(radius,height/2));
            // 向上取整：截断会让网页可用高度比内容少零点几像素，底边被裁掉
            var size=new Size((int)Math.Ceiling(Math.Max(320,Math.Min(width,640))*scale),(int)Math.Ceiling(Math.Max(48,Math.Min(height,240))*scale));
            miniPill=radius*2>=height;
            if(!mini){
                if(WindowState!=FormWindowState.Normal) WindowState=FormWindowState.Normal;
                fullBounds=Bounds; pinBeforeMini=TopMost; mini=true;
                MinimumSize=Size.Empty;
                FormBorderStyle=FormBorderStyle.None;
                TopMost=true;
                var area=Screen.FromControl(this).WorkingArea;
                Bounds=new Rectangle(miniAt ?? new Point(area.Right-size.Width-(int)(24*scale),area.Top+(int)(24*scale)),size);
                Send(new{type="pin",value=true});
            } else Size=size;
            Bounds=Fit(Bounds,Screen.FromRectangle(Bounds).WorkingArea);
            Round();
        } else if(mini){
            miniAt=Location; mini=false;
            Region=null;
            FormBorderStyle=FormBorderStyle.Sizable;
            MinimumSize=new Size((int)(720*scale),(int)(480*scale));
            Bounds=Fit(fullBounds,Screen.FromRectangle(fullBounds).WorkingArea);
            TopMost=pinBeforeMini;
            Send(new{type="pin",value=TopMost});
        }
    }
    protected override void WndProc(ref Message m){
        if(player!=null && player.Receive(m)) return;
        if(m.Msg==0x312 && m.WParam.ToInt32()==hotkey && hotkey!=0) {
            // Pressing the current shortcut while choosing a new one keeps it, without a capture.
            if(listening) Send(new{type="bound",mods=hotMods,code=hotCode,shortcut});
            else BeginInvoke(new Action(TakeFrame));
            return;
        }
        base.WndProc(ref m);
    }
    async void TakeFrame(){
        if(capturing) { Send(new{type="error",error="正在取帧，请稍候"}); return; }
        capturing=true;
        try {
            var watch=System.Diagnostics.Stopwatch.StartNew(); Send(new{type="capturing"});
            Inspect(false);
            if(player.Identity==null) throw new Exception("请先在 PotPlayer 播放本地视频");
            var playback=player.Identity;
            var name=player.Name;
            var seconds=player.Time/1000;
            string image="";
            try { image=await player.Frame(fullHD); } catch(System.ComponentModel.Win32Exception) {} catch(IOException) {}
            Send(new{type="capture",playback,name,seconds,image,frameMs=watch.ElapsedMilliseconds});
        } catch(Exception e){ Send(new{type="error",captureFailed=true,error=e.Message}); }
        finally { capturing=false; }
    }
    readonly System.Threading.SemaphoreSlim opening=new System.Threading.SemaphoreSlim(1,1);
    void Open(string url){
        if(url!=Origin && !url.StartsWith(Origin+"#/",StringComparison.Ordinal)) throw new Exception("主站地址无效");
        System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(url){UseShellExecute=true});
    }
    // Limits are set per request: a full batch can reach 13 MB and needs over a minute
    // on a slow uplink. Keep upload in step with LARGE_BODY_TIMEOUT in server/app.mjs.
    static readonly HttpClient DeviceClient=new HttpClient(new HttpClientHandler{AllowAutoRedirect=false,UseCookies=false}){Timeout=System.Threading.Timeout.InfiniteTimeSpan};
    static string Credential(){
        var file=Path.Combine(Profile,"device.dpapi");
        byte[] bytes;
        if(File.Exists(file)) bytes=ProtectedData.Unprotect(File.ReadAllBytes(file),null,DataProtectionScope.CurrentUser);
        else {
            bytes=new byte[32];
            using(var rng=RandomNumberGenerator.Create()) rng.GetBytes(bytes);
            File.WriteAllBytes(file,ProtectedData.Protect(bytes,null,DataProtectionScope.CurrentUser));
        }
        return BitConverter.ToString(bytes).Replace("-","").ToLowerInvariant();
    }
    async Task Device(string id,string action,string body){
        try {
            if(action!="start" && action!="state" && action!="upload" && action!="status" && action!="disconnect") throw new ArgumentException();
            using(var limit=new System.Threading.CancellationTokenSource(TimeSpan.FromSeconds(action=="upload"?300:45)))
            using(var req=new HttpRequestMessage(HttpMethod.Post,Origin+"api/desktop/"+action)){
                req.Headers.Authorization=new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer",Credential());
                req.Headers.Add("Origin",Origin.TrimEnd('/'));
                req.Content=new StringContent(body,Encoding.UTF8,"application/json");
                using(var res=await DeviceClient.SendAsync(req,limit.Token))
                    Send(new{type="deviceReply",id,status=(int)res.StatusCode,body=await res.Content.ReadAsStringAsync()});
            }
        } catch(Exception){ Send(new{type="deviceReply",id,status=0,body=""}); }
    }
    async void PanelMessage(object sender,CoreWebView2WebMessageReceivedEventArgs e){
        if(!e.Source.StartsWith(Local,StringComparison.Ordinal)) return;
        try {
            dynamic m=json.DeserializeObject(e.WebMessageAsJson);
            switch((string)m["type"]){
                #if SMOKE
                case "test":
                    if((string)m["value"]=="PASS capture") {
                        using(var file=File.Create(Path.Combine(Root,"panel.png")))
                            await panel.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,file);
                    }
                     File.AppendAllText(Path.Combine(Root,"smoke.log"),(string)m["value"]+"\n"); break;
                case "exit": Close(); break;
                case "testKey":
                    if(hotkey!=0) {
                        var msg=Message.Create(Handle,0x312,(IntPtr)hotkey,IntPtr.Zero);
                        WndProc(ref msg);
                    }
                    break;
#endif
                case "ready": Bind(m["mods"],m["code"]); Inspect(true); poll.Start(); Player.Warm(); break;
                case "bind": Bind(m["mods"],m["code"]); break;
                case "scale": Rescale(Convert.ToSingle(m["value"])); break;
                case "listen": listening=(bool)m["value"]; break;
                case "quality": fullHD=(int)m["value"]==1080; break;
                case "capture": TakeFrame(); break;
                case "show": if(WindowState==FormWindowState.Minimized) WindowState=FormWindowState.Normal; Activate(); break;
                case "pin":
                    var want=m.ContainsKey("value")?(bool)m["value"]:!TopMost;
                    if(mini) pinBeforeMini=want; else TopMost=want;
                    Send(new{type="pin",value=mini||TopMost}); break;
                case "mode": Mode((string)m["mode"],m.ContainsKey("width")?(int)m["width"]:440,m.ContainsKey("height")?(int)m["height"]:58,m.ContainsKey("radius")?(int)m["radius"]:18); break;
                case "drag": if(mini){ ReleaseCapture(); SendMessage(Handle,0xA1,2,0); } break;
                case "folder": Directory.CreateDirectory(Profile); System.Diagnostics.Process.Start("explorer.exe","\""+Profile+"\""); break;
                case "yield": if(player.Window!=IntPtr.Zero && IsWindow(player.Window)) SetForegroundWindow(player.Window); break;
                case "open": {
                    string request=m.ContainsKey("id") ? (string)m["id"] : null;
                    await opening.WaitAsync();
                    try {
                        Open((string)m["url"]);
                        if(request!=null) Send(new{type="opened",id=request});
                    } catch(Exception) {
                        string reason="未能打开默认浏览器，请在待同步中重试";
                        if(request!=null) Send(new{type="opened",id=request,error=reason});
                        else Send(new{type="error",error=reason});
                    } finally { opening.Release(); }
                    break;
                }
                case "updateAuto":
                    updater.Allowed=(bool)m["value"];
                    Send(new{type="update",state="version",current=Build.Version});
                    updateTimer.Start();
                    if(updater.Allowed) await updater.Check(false);
                    break;
                case "updateCheck": await updater.Check(true); break;
                case "updateNow": if(updater.Ready!=null){ relaunch=true; Close(); } break;
                case "device": await Device((string)m["id"],(string)m["action"],(string)m["body"]); break;
                case "catalog":
                    string url=m["url"];
                    if(!url.StartsWith(Origin+"api/catalog",StringComparison.Ordinal)) return;
                    string id=m["id"];
                    try {
                        using(var response=await Client.GetAsync(url))
                            Send(new{type="catalog",id,status=(int)response.StatusCode,body=await response.Content.ReadAsStringAsync()});
                    } catch(Exception){ Send(new{type="catalog",id,status=503,body=""}); }
                    break;
            }
        } catch(Exception ex){ Send(new{type="error",error=ex.Message}); }
    }
}
