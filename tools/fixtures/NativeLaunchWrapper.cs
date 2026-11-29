using System;
using System.Diagnostics;
using System.IO;

// Simulates launchers whose actual window belongs to a different executable.
class NativeLaunchWrapper {
    static void Main() {
        Process.Start(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"NativeOpening.exe"),"--splash");
    }
}
