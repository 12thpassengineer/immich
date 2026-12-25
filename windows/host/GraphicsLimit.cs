using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

namespace ImmichForWindows;

/// <summary>
/// Windows can't limit how much of a graphics card a program uses. Immich's work on the card is done by ffmpeg, so
/// this pauses ffmpeg for part of every half second, and the card is free for that part.
/// </summary>
internal sealed class GraphicsLimit : IDisposable
{
    private const int CycleMs = 500;
    private readonly JobObject _job;
    private readonly ManualResetEvent _closing = new(false);
    private readonly Thread _thread;
    private readonly HashSet<int> _others = new();
    private volatile int _percent = 100;

    public GraphicsLimit(JobObject job)
    {
        _job = job;
        _thread = new Thread(Run) { IsBackground = true, Priority = ThreadPriority.AboveNormal };
        _thread.Start();
    }

    public void Set(int percent) => _percent = Math.Max(10, Math.Min(100, percent));

    private void Run()
    {
        while (!_closing.WaitOne(0))
        {
            var percent = _percent;
            var programs = percent < 100 ? FindPrograms() : new List<Process>();
            if (programs.Count == 0)
            {
                _closing.WaitOne(CycleMs);
                continue;
            }
            _closing.WaitOne(CycleMs * percent / 100);
            ForEach(programs, NtSuspendProcess);
            try
            {
                _closing.WaitOne(CycleMs * (100 - percent) / 100);
            }
            finally
            {
                ForEach(programs, NtResumeProcess);
                programs.ForEach(program => program.Dispose());
            }
        }
    }

    /// <summary>Asks each program for its name only once, as Windows takes long to answer.</summary>
    private List<Process> FindPrograms()
    {
        var ids = new HashSet<int>(_job.GetProcessIds());
        _others.IntersectWith(ids);
        ids.ExceptWith(_others);
        var found = new List<Process>();
        foreach (var id in ids)
        {
            try
            {
                var process = Process.GetProcessById(id);
                if (string.Equals(process.ProcessName, "ffmpeg", StringComparison.OrdinalIgnoreCase))
                {
                    _ = process.Handle; // held open, so the same program is paused and resumed
                    found.Add(process);
                }
                else
                {
                    _others.Add(id);
                    process.Dispose();
                }
            }
            catch (Exception error) when (error is ArgumentException or InvalidOperationException or System.ComponentModel.Win32Exception)
            {
                // it has just ended
            }
        }
        return found;
    }
    private static void ForEach(List<Process> programs, Func<IntPtr, int> action)
    {
        foreach (var program in programs)
        {
            action(program.Handle);
        }
    }

    public void Dispose()
    {
        _closing.Set();
        _thread.Join(CycleMs * 2);
    }

    [DllImport("ntdll.dll")]
    private static extern int NtSuspendProcess(IntPtr process);

    [DllImport("ntdll.dll")]
    private static extern int NtResumeProcess(IntPtr process);
}
