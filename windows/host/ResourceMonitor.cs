using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Linq;
using System.Threading;

namespace ImmichForWindows;

/// <summary>What Immich uses of this PC now, in percent of the whole PC. Measured every two seconds.</summary>
internal sealed class ResourceMonitor : IDisposable
{
    private const int IntervalMs = 2000;
    private readonly JobObject _job;
    private readonly Action<object> _onMeasured;
    private readonly long _totalMemory;
    private readonly ManualResetEvent _closing = new(false);
    private Dictionary<string, CounterSample> _graphicsSamples = new();

    public ResourceMonitor(JobObject job, long totalMemory, Action<object> onMeasured)
    {
        _job = job;
        _totalMemory = totalMemory;
        _onMeasured = onMeasured;
        new Thread(Run) { IsBackground = true, Priority = ThreadPriority.BelowNormal }.Start();
    }

    private void Run()
    {
        var watch = Stopwatch.StartNew();
        var time = _job.GetProcessorTime();
        while (!_closing.WaitOne(IntervalMs))
        {
            var now = _job.GetProcessorTime();
            var cpu = (now - time).TotalMilliseconds / watch.Elapsed.TotalMilliseconds / Environment.ProcessorCount * 100;
            watch.Restart();
            time = now;
            var memory = _job.GetMemory();
            _onMeasured(new
            {
                cpuPercent = Round(cpu),
                memoryPercent = Round(memory * 100.0 / _totalMemory),
                memoryBytes = memory,
                graphicsPercent = Round(Log.Try(MeasureGraphics, 0)),
            });
        }
    }

    private static double Round(double value) => Math.Round(Math.Max(0, Math.Min(100, value)), 1);

    /// <summary>The busiest part of the card, as Task Manager shows it, counting only Immich's programs.</summary>
    private double MeasureGraphics()
    {
        var ids = new HashSet<string>(_job.GetProcessIds().Select(id => id.ToString(CultureInfo.InvariantCulture)));
        // Reading these numbers is slow, and only ffmpeg ever uses the card.
        if (!Process.GetProcessesByName("ffmpeg").Any(process => ids.Contains(process.Id.ToString(CultureInfo.InvariantCulture)))
            || !PerformanceCounterCategory.Exists("GPU Engine"))
        {
            _graphicsSamples.Clear();
            return 0;
        }

        var samples = new Dictionary<string, CounterSample>();
        var engines = new Dictionary<string, double>();
        var counters = new PerformanceCounterCategory("GPU Engine").ReadCategory()["Utilization Percentage"];
        foreach (InstanceData data in counters.Values)
        {
            // pid_1234_luid_0x00000000_0x0000ABCD_phys_0_eng_5_engtype_VideoEncode
            var parts = data.InstanceName.Split(new[] { '_' }, 3);
            if (parts.Length < 3 || !ids.Contains(parts[1]))
            {
                continue;
            }
            samples[data.InstanceName] = data.Sample;
            if (_graphicsSamples.TryGetValue(data.InstanceName, out var before))
            {
                engines.TryGetValue(parts[2], out var sum);
                engines[parts[2]] = sum + CounterSample.Calculate(before, data.Sample);
            }
        }
        _graphicsSamples = samples;
        return engines.Count == 0 ? 0 : engines.Values.Max();
    }

    public void Dispose() => _closing.Set();
}
