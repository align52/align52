// three-line test of Process.Start with shell execute
using System.Diagnostics;
try { var p = Process.Start(new ProcessStartInfo("https://example.com/a52?x=1&y=2") { UseShellExecute = true }); Console.WriteLine("Process.Start returned: " + (p == null ? "null" : "process " + p.StartInfo.FileName)); }
catch (Exception e) { Console.WriteLine("Process.Start threw: " + e.GetType().Name + ": " + e.Message); }
