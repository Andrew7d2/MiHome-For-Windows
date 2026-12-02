param([string]$IconFile,[string]$Output)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class IconDrawProbe {
 [StructLayout(LayoutKind.Sequential)] struct Header {public uint size;public int width,height;public ushort planes,bpp;public uint compression,imageSize;public int xp,yp;public uint used,important;}
 [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr LoadImage(IntPtr instance,string name,uint type,int width,int height,uint flags);
 [DllImport("user32.dll", SetLastError=true)] static extern bool DrawIconEx(IntPtr dc,int x,int y,IntPtr icon,int width,int height,uint step,IntPtr brush,uint flags);
 [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr icon);
 [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
 [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
 [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
 [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc,IntPtr obj);
 [DllImport("gdi32.dll")] static extern IntPtr CreateDIBSection(IntPtr dc,ref Header info,uint usage,out IntPtr bits,IntPtr section,uint offset);
 [DllImport("gdi32.dll")] static extern bool GdiFlush();
 public static byte[] Render(string file,int size,int r,int g,int b) {
  IntPtr icon=LoadImage(IntPtr.Zero,file,1,size,size,16);
  if(icon==IntPtr.Zero) throw new Exception("LoadImage failed");
  IntPtr dc=CreateCompatibleDC(IntPtr.Zero),bits;
  Header info=new Header {size=40,width=size,height=-size,planes=1,bpp=32};
  IntPtr bmp=CreateDIBSection(dc,ref info,0,out bits,IntPtr.Zero,0);
  IntPtr old=SelectObject(dc,bmp);
  byte[] data=new byte[size*size*4];
  for(int i=0;i<data.Length;i+=4) {data[i]=(byte)b;data[i+1]=(byte)g;data[i+2]=(byte)r;data[i+3]=255;}
  Marshal.Copy(data,0,bits,data.Length);
  try {
   if(!DrawIconEx(dc,0,0,icon,size,size,0,IntPtr.Zero,3)) throw new Exception("DrawIconEx failed");
   GdiFlush();Marshal.Copy(bits,data,0,data.Length);
   return data;
  } finally {SelectObject(dc,old);DeleteObject(bmp);DeleteDC(dc);DestroyIcon(icon);}
 }
}
"@
$taskSizes = @(16,20,24,32,40,48,64,96)
$taskBackgrounds = @([Drawing.Color]::White,[Drawing.Color]::FromArgb(207,229,234),[Drawing.Color]::FromArgb(24,30,37))
$taskBitmap = New-Object Drawing.Bitmap(850,390)
$taskGraphics = [Drawing.Graphics]::FromImage($taskBitmap)
$taskFont = New-Object Drawing.Font('Segoe UI',10)
try {
 for($row=0;$row -lt $taskBackgrounds.Count;$row++) {
  $taskBackground=$taskBackgrounds[$row]
  $taskBrush=New-Object Drawing.SolidBrush($taskBackground)
  $taskGraphics.FillRectangle($taskBrush,0,$row*130,850,130);$taskBrush.Dispose()
  for($i=0;$i -lt $taskSizes.Count;$i++) {
   $taskSize=$taskSizes[$i]
   $taskData=[IconDrawProbe]::Render($IconFile,$taskSize,$taskBackground.R,$taskBackground.G,$taskBackground.B)
   $taskNative=New-Object Drawing.Bitmap($taskSize,$taskSize,([Drawing.Imaging.PixelFormat]::Format32bppRgb))
   try {
    $taskLock=$taskNative.LockBits((New-Object Drawing.Rectangle(0,0,$taskSize,$taskSize)),[Drawing.Imaging.ImageLockMode]::WriteOnly,[Drawing.Imaging.PixelFormat]::Format32bppRgb)
    try {[Runtime.InteropServices.Marshal]::Copy($taskData,0,$taskLock.Scan0,$taskData.Length)} finally {$taskNative.UnlockBits($taskLock)}
    $taskGraphics.DrawImageUnscaled($taskNative,15+$i*104,12+$row*130)
   } finally {$taskNative.Dispose()}
   $taskTextBrush=if($row -eq 2){[Drawing.Brushes]::White}else{[Drawing.Brushes]::Black}
   $taskGraphics.DrawString("$taskSize px",$taskFont,$taskTextBrush,15+$i*104,112+$row*130)
  }
 }
 $taskBitmap.Save($Output,[Drawing.Imaging.ImageFormat]::Png)
} finally {$taskFont.Dispose();$taskGraphics.Dispose();$taskBitmap.Dispose()}
Write-Output 'Windows LoadImage + DrawIconEx into native DIB: 8 sizes / 3 backgrounds rendered'
