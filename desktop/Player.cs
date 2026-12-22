using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Security.Cryptography;
using System.Globalization;
using System.Windows.Forms;

class Player {
    [DllImport("user32.dll")]
    static extern IntPtr SendMessageTimeout(IntPtr h, int msg, int code, IntPtr arg, int flags, int ms, out IntPtr result);
    [DllImport("user32.dll")]
    static extern IntPtr GetForegroundWindow();
    [StructLayout(LayoutKind.Sequential)]
    struct CopyData { public IntPtr type; public int size; public IntPtr bytes; }
    IntPtr target, receiver;
    string path;
    public string Identity, Name;
    public int Time, Duration;
    public bool Running;
    public bool Receive(Message m) {
        if (m.Msg != 74 || target == IntPtr.Zero || m.LParam == IntPtr.Zero) return false;
        var data = (CopyData)Marshal.PtrToStructure(m.LParam, typeof(CopyData));
        if (data.type.ToInt64()!=0x6020 || data.size<1 || data.size>131072) return false;
        var bytes = new byte[data.size];
        Marshal.Copy(data.bytes, bytes, 0, bytes.Length);
        path = Encoding.UTF8.GetString(bytes).TrimEnd('\0');
        return true;
    }
    int Query(int code) {
        IntPtr value;
        return SendMessageTimeout(target, 1024, code, code==0x6020 ? receiver : IntPtr.Zero,
            2, 200, out value)==IntPtr.Zero ? -1 : (int)value.ToInt64();
    }
    IntPtr selected;
    public IntPtr Window { get { return selected; } }
    public void Poll(IntPtr window) {
        receiver = window;
        IntPtr found = IntPtr.Zero;
        foreach (var name in new[]{"PotPlayerMini64","PotPlayerMini","PotPlayerMini32","PotPlayer64","PotPlayer"}) {
            foreach (var process in Process.GetProcessesByName(name)) using (process) {
                try {
                    var h = process.MainWindowHandle;
                    if (h!=IntPtr.Zero && (found==IntPtr.Zero || h==selected)) found=h;
                    if (h!=IntPtr.Zero && h==GetForegroundWindow()) found=selected=h;
                } catch (InvalidOperationException) {}
            }
        }
        target=selected=found;
        Running=target!=IntPtr.Zero;
        path=Identity=Name=null;
        if (!Running) return;
        try {
            Duration=Query(0x5002);
            if (Duration<=0 || Query(0x6020)<0 || String.IsNullOrEmpty(path)) return;
            Time=Query(0x5004);
            if (Time<0 || path.Length<4 || path[1]!=':' || path[2]!='\\' || path.Contains("\"") || !File.Exists(path)) return;
            Name=Path.GetFileName(path);
            using(var sha=SHA256.Create())
                Identity=Convert.ToBase64String(sha.ComputeHash(Encoding.UTF8.GetBytes(path)));
        } catch (ArgumentException) { Name=null; }
        finally { target=IntPtr.Zero; }
    }
    // Retry JPEG compression in memory. Seeking the original 4K file for each
    // quality level can take seconds, especially on a cold or external drive.
    static string Pack(MemoryStream buffer) {
        const int maxBytes=383982;
        const string prefix="data:image/jpeg;base64,";
        if(buffer.Length<=maxBytes) return prefix+Convert.ToBase64String(buffer.ToArray());
        buffer.Position=0;
        var codec=Array.Find(System.Drawing.Imaging.ImageCodecInfo.GetImageEncoders(),
            c=>c.FormatID==System.Drawing.Imaging.ImageFormat.Jpeg.Guid);
        if(codec==null) return "";
        using(var frame=System.Drawing.Image.FromStream(buffer)){
            foreach(long quality in new long[]{88,75,55,35,18,8}){
                using(var output=new MemoryStream())
                using(var options=new System.Drawing.Imaging.EncoderParameters(1)){
                    options.Param[0]=new System.Drawing.Imaging.EncoderParameter(System.Drawing.Imaging.Encoder.Quality,quality);
                    frame.Save(output,codec,options);
                    if(output.Length<=maxBytes) return prefix+Convert.ToBase64String(output.ToArray());
                }
            }
        }
        return "";
    }
    static string Tool() {
        var exe=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"ffmpeg.exe");
        return File.Exists(exe)?exe:"ffmpeg.exe";
    }
    // The first launch of a 200 MB ffmpeg.exe waits for disk and antivirus.
    // Pay for that at startup instead of on the first capture.
    public static void Warm() {
        Task.Run(delegate {
            try {
                using(var proc=Process.Start(new ProcessStartInfo(Tool(),"-v quiet -version"){
                    UseShellExecute=false, CreateNoWindow=true, RedirectStandardOutput=true
                })) { proc.StandardOutput.ReadToEnd(); proc.WaitForExit(10000); }
            } catch(Exception) {}
        });
    }
    public async Task<string> Frame(bool fullHD) {
        string file=path;
        string seconds=(Time/1000.0).ToString("F3",CultureInfo.InvariantCulture);
        // Bound both axes, swap the box for vertical videos, never enlarge the source.
        string filter=String.Format(CultureInfo.InvariantCulture,
            "scale='min(iw,if(gte(iw,ih),{0},{1}))':'min(ih,if(gte(iw,ih),{1},{0}))':force_original_aspect_ratio=decrease",
            fullHD?1920:1280, fullHD?1080:720);
        return await Task.Run(async delegate {
            int q=fullHD?3:4;
                var start=new ProcessStartInfo(Tool(),
                    "-nostdin -v error -protocol_whitelist file -ss "+seconds+" -i \""+file+
                    "\" -map 0:V:0 -frames:v 1 -vf "+filter+" -q:v "+q+" -f image2pipe -c:v mjpeg pipe:1"){
                    UseShellExecute=false, CreateNoWindow=true, RedirectStandardOutput=true
                };
                using(var proc=Process.Start(start))
                using(var buffer=new MemoryStream()){
                    var read=proc.StandardOutput.BaseStream.CopyToAsync(buffer);
                    if(!proc.WaitForExit(10000)) {
                        proc.Kill();
                        await read;
                        return "";
                    }
                    await read;
                    if(proc.ExitCode!=0 || buffer.Length==0) return "";
                    return Pack(buffer);
                }
        });
    }
}
