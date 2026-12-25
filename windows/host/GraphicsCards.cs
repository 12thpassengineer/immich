using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

namespace ImmichForWindows;

/// <summary>Lists the graphics cards in the same order as ffmpeg numbers them.</summary>
internal static class GraphicsCards
{
    private const uint SoftwareAdapter = 2;
    private const uint Microsoft = 0x1414; // stands in when there is no graphics card

    public static object[] Find()
    {
        var cards = new List<object>();
        var seen = new Dictionary<string, int>();
        var factoryId = typeof(IDXGIFactory1).GUID;
        if (CreateDXGIFactory1(ref factoryId, out var factory) < 0)
        {
            return cards.ToArray();
        }
        for (uint index = 0; factory.EnumAdapters1(index, out var adapter) >= 0; index++)
        {
            adapter.GetDesc1(out var description);
            if ((description.Flags & SoftwareAdapter) == 0 && description.VendorId != Microsoft)
            {
                // Without the index, which changes when a screen or a dock is connected.
                var model = $"{description.VendorId:x4}-{description.DeviceId:x4}";
                seen[model] = seen.TryGetValue(model, out var count) ? count + 1 : 1;
                cards.Add(new
                {
                    id = $"{model}-{seen[model]}",
                    index,
                    name = description.Description.Replace("(R)", "").Replace("(TM)", "").Trim(),
                    vendorId = description.VendorId,
                    memoryMb = (long)(description.DedicatedVideoMemory.ToUInt64() / 1024 / 1024),
                    isDedicated = IsDedicated(adapter, description),
                });
            }
            Marshal.ReleaseComObject(adapter);
        }
        Marshal.ReleaseComObject(factory);
        return cards.ToArray();
    }

    /// <summary>A graphics card is dedicated if it has its own memory instead of sharing the processor's.</summary>
    private static bool IsDedicated(IDXGIAdapter1 adapter, AdapterDescription description)
    {
        const uint nvidia = 0x10DE;
        const int featureLevel11 = 0xb000;
        const int architecture = 1;
        const int checkFeatureSupportSlot = 13;
        var deviceId = new Guid("189819f1-1db6-4b57-be54-1821339b85f7");
        try
        {
            if (D3D12CreateDevice(adapter, featureLevel11, ref deviceId, out var device) >= 0)
            {
                try
                {
                    var functions = Marshal.ReadIntPtr(device);
                    var slot = Marshal.ReadIntPtr(functions, checkFeatureSupportSlot * IntPtr.Size);
                    var check = Marshal.GetDelegateForFunctionPointer<CheckFeatureSupport>(slot);
                    var result = new Architecture();
                    if (check(device, architecture, ref result, Marshal.SizeOf(result)) >= 0)
                    {
                        return result.SharesMemoryWithProcessor == 0;
                    }
                }
                finally
                {
                    Marshal.Release(device);
                }
            }
        }
        catch (Exception error) when (error is DllNotFoundException or EntryPointNotFoundException)
        {
            // Direct3D 12 is not available
        }
        return description.VendorId == nvidia || description.DedicatedVideoMemory.ToUInt64() >= 3UL << 30;
    }

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int CheckFeatureSupport(IntPtr device, int feature, ref Architecture data, int size);

    [StructLayout(LayoutKind.Sequential)]
    private struct Architecture
    {
        public uint NodeIndex;
        public int IsTileBased;
        public int SharesMemoryWithProcessor;
        public int IsCacheCoherent;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct AdapterDescription
    {
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)]
        public string Description;
        public uint VendorId;
        public uint DeviceId;
        public uint SubSysId;
        public uint Revision;
        public UIntPtr DedicatedVideoMemory;
        public UIntPtr DedicatedSystemMemory;
        public UIntPtr SharedSystemMemory;
        public uint LuidLow;
        public int LuidHigh;
        public uint Flags;
    }

    [ComImport, Guid("770aae78-f26f-4dba-a829-253c83d1b387"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IDXGIFactory1
    {
        void SetPrivateData();
        void SetPrivateDataInterface();
        void GetPrivateData();
        void GetParent();
        void EnumAdapters();
        void MakeWindowAssociation();
        void GetWindowAssociation();
        void CreateSwapChain();
        void CreateSoftwareAdapter();
        [PreserveSig]
        int EnumAdapters1(uint index, out IDXGIAdapter1 adapter);
    }

    [ComImport, Guid("29038f61-3839-4626-91fd-086879011a05"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IDXGIAdapter1
    {
        void SetPrivateData();
        void SetPrivateDataInterface();
        void GetPrivateData();
        void GetParent();
        void EnumOutputs();
        void GetDesc();
        void CheckInterfaceSupport();
        void GetDesc1(out AdapterDescription description);
    }

    [DllImport("dxgi.dll")]
    private static extern int CreateDXGIFactory1(ref Guid id, out IDXGIFactory1 factory);

    [DllImport("d3d12.dll")]
    private static extern int D3D12CreateDevice([MarshalAs(UnmanagedType.IUnknown)] object adapter, int featureLevel, ref Guid id, out IntPtr device);
}
