using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;

namespace ImmichForWindows;

/// <summary>
/// Holds every program Immich is made of, so Windows itself enforces the processor and memory limits,
/// and ends all of them if this app is ever forced to close.
/// </summary>
internal sealed class JobObject : IDisposable
{
    private const int ExtendedLimitInformation = 9;
    private const uint LimitAffinity = 0x10;
    private const uint LimitPriorityClass = 0x20;
    private const uint LimitJobMemory = 0x200;
    private const uint LimitDieOnUnhandledException = 0x400;
    private const uint LimitKillOnJobClose = 0x2000;
    private const uint BelowNormalPriority = 0x4000;

    private readonly IntPtr _handle;

    public JobObject()
    {
        _handle = CreateJobObject(IntPtr.Zero, null);
        if (_handle == IntPtr.Zero)
        {
            throw new Win32Exception();
        }
        Apply(new ExtendedLimits());
    }

    public void Add(Process process)
    {
        if (!AssignProcessToJobObject(_handle, process.Handle))
        {
            throw new Win32Exception();
        }
    }

    /// <summary>Allows the first <paramref name="cpus"/> processor threads and this much memory in total.</summary>
    public void SetLimits(int cpus, long memoryBytes)
    {
        var limits = new ExtendedLimits();
        limits.Basic.LimitFlags = LimitJobMemory;
        limits.JobMemoryLimit = new UIntPtr((ulong)memoryBytes);

        using var self = Process.GetCurrentProcess();
        if (GetProcessAffinityMask(self.Handle, out _, out var available))
        {
            limits.Basic.LimitFlags |= LimitAffinity;
            limits.Basic.Affinity = new UIntPtr(TakeLowestBits(available.ToUInt64(), cpus));
        }
        Apply(limits);
    }

    private static ulong TakeLowestBits(ulong available, int count)
    {
        ulong taken = 0;
        for (var bit = 0; bit < 64 && count > 0; bit++)
        {
            var mask = 1UL << bit;
            if ((available & mask) != 0)
            {
                taken |= mask;
                count--;
            }
        }
        return taken;
    }

    private void Apply(ExtendedLimits limits)
    {
        // Below normal, so the program in front of the user always comes first.
        limits.Basic.LimitFlags |= LimitKillOnJobClose | LimitDieOnUnhandledException | LimitPriorityClass;
        limits.Basic.PriorityClass = BelowNormalPriority;
        if (!SetInformationJobObject(_handle, ExtendedLimitInformation, ref limits, Marshal.SizeOf(limits)))
        {
            throw new Win32Exception();
        }
    }

    public void Dispose() => CloseHandle(_handle);

    [StructLayout(LayoutKind.Sequential)]
    private struct BasicLimits
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IoCounters
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ExtendedLimits
    {
        public BasicLimits Basic;
        public IoCounters Io;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr CreateJobObject(IntPtr attributes, string? name);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits limits, int size);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetProcessAffinityMask(IntPtr process, out UIntPtr current, out UIntPtr available);

    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);
}
