// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Services other computers announce on the local network, asked of Windows's own DNS client. It
 * already owns the multicast port and its firewall rule, so this process opens no socket.
 */
export const WINDOWS_NEARBY_SERVICES_NATIVE_SOURCE = String.raw`
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Threading;

public static class OmnesisNearbyServices {
  const int PENDING=9506,POINTER=12,FREE_LIST=1,MAX_SERVICES=16,MAX_TEXT=8,MAX_LENGTH=256;
  delegate void Browsed(uint status,IntPtr context,IntPtr records);
  delegate void Resolved(uint status,IntPtr context,IntPtr instance);
  [StructLayout(LayoutKind.Sequential)] struct Request {
    public uint version,adapter;public IntPtr name,callback,context;
  }
  [StructLayout(LayoutKind.Sequential)] struct Record {
    public IntPtr next,name;public ushort type,length;public uint flags,ttl,reserved;public IntPtr target;
  }
  [StructLayout(LayoutKind.Sequential)] struct Instance {
    public IntPtr name,host,address4,address6;public ushort port,priority,weight;public uint properties;
    public IntPtr keys,values;public uint adapter;
  }
  [DllImport("dnsapi.dll")] static extern int DnsServiceBrowse(ref Request request,IntPtr cancel);
  [DllImport("dnsapi.dll")] static extern int DnsServiceBrowseCancel(IntPtr cancel);
  [DllImport("dnsapi.dll")] static extern int DnsServiceResolve(ref Request request,IntPtr cancel);
  [DllImport("dnsapi.dll")] static extern int DnsServiceResolveCancel(IntPtr cancel);
  [DllImport("dnsapi.dll")] static extern void DnsServiceFreeInstance(IntPtr instance);
  [DllImport("dnsapi.dll")] static extern void DnsFree(IntPtr data,int kind);

  static readonly object gate=new object();
  static readonly HashSet<string> seen=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
  static readonly Queue<string> waiting=new Queue<string>();
  static readonly List<Dictionary<string,object>> found=new List<Dictionary<string,object>>();
  static readonly AutoResetEvent changed=new AutoResetEvent(false);
  static uint failure;

  // An announcement is somebody else's text. Whatever is too long is left out, never shortened.
  static string Text(IntPtr value) {
    if(value==IntPtr.Zero) return null;
    string text=Marshal.PtrToStringUni(value);
    return text.Length>MAX_LENGTH ? null : text;
  }
  static void OnBrowsed(uint status,IntPtr context,IntPtr records) {
    lock(gate) {
      if(status!=0) failure=status;
      int count=0;
      for(IntPtr at=records;at!=IntPtr.Zero && count++<256;) {
        Record record=(Record)Marshal.PtrToStructure(at,typeof(Record));
        // A departing service is announced once more with no time left.
        string name=record.type==POINTER && record.ttl!=0 ? Text(record.target) : null;
        if(name!=null && seen.Count<MAX_SERVICES && seen.Add(name)) waiting.Enqueue(name);
        at=record.next;
      }
    }
    if(records!=IntPtr.Zero) DnsFree(records,FREE_LIST);
    changed.Set();
  }
  static void OnResolved(uint status,IntPtr context,IntPtr data) {
    if(status==0 && data!=IntPtr.Zero) {
      Instance instance=(Instance)Marshal.PtrToStructure(data,typeof(Instance));
      List<string> addresses=new List<string>();Dictionary<string,object> text=new Dictionary<string,object>();
      if(instance.address4!=IntPtr.Zero) {
        byte[] bytes=new byte[4];Marshal.Copy(instance.address4,bytes,0,4);
        // Windows returns the four octets as one host-order number.
        if(BitConverter.IsLittleEndian) Array.Reverse(bytes);
        addresses.Add(new IPAddress(bytes).ToString());
      }
      if(instance.address6!=IntPtr.Zero) {
        byte[] bytes=new byte[16];Marshal.Copy(instance.address6,bytes,0,16);
        addresses.Add(new IPAddress(bytes).ToString());
      }
      for(int index=0;index<Math.Min(instance.properties,MAX_TEXT) && instance.keys!=IntPtr.Zero && instance.values!=IntPtr.Zero;index++) {
        string key=Text(Marshal.ReadIntPtr(instance.keys,index*IntPtr.Size)),value=Text(Marshal.ReadIntPtr(instance.values,index*IntPtr.Size));
        if(key!=null && value!=null) text[key]=value;
      }
      Dictionary<string,object> service=new Dictionary<string,object>();
      service["host"]=Text(instance.host);service["port"]=(int)instance.port;
      service["addresses"]=addresses;service["text"]=text;
      lock(gate) if(found.Count<MAX_SERVICES) found.Add(service);
    }
    if(data!=IntPtr.Zero) DnsServiceFreeInstance(data);
    changed.Set();
  }
  static Request Ask(string name,Delegate callback) {
    Request request=new Request();request.version=1;
    // Windows reads the name after the call returns; this process ends soon after the search.
    request.name=Marshal.StringToHGlobalUni(name);
    request.callback=Marshal.GetFunctionPointerForDelegate(callback);
    return request;
  }
  static IntPtr Cancellation() {
    IntPtr cancel=Marshal.AllocHGlobal(IntPtr.Size);Marshal.WriteIntPtr(cancel,IntPtr.Zero);return cancel;
  }
  /** Answers after the milliseconds given, or a moment after the first service is complete. */
  public static List<Dictionary<string,object>> Find(string type,long milliseconds) {
    OmnesisPrivateFile.Stage="nearby-services";
    if(milliseconds<1 || milliseconds>10000 || type.Length>64) throw new InvalidDataException();
    Browsed browsed=OnBrowsed;Resolved resolved=OnResolved;
    IntPtr browsing=Cancellation();List<IntPtr> resolving=new List<IntPtr>();
    Request browse=Ask(type,browsed);
    int status=DnsServiceBrowse(ref browse,browsing);
    if(status!=PENDING) throw new Win32Exception(status);
    System.Diagnostics.Stopwatch clock=System.Diagnostics.Stopwatch.StartNew();
    long end=milliseconds;
    try {
      while(clock.ElapsedMilliseconds<end) {
        string next=null;
        lock(gate) {
          if(failure!=0) throw new Win32Exception((int)failure);
          if(waiting.Count!=0) next=waiting.Dequeue();
          else if(found.Count!=0 && found.Count==seen.Count) end=Math.Min(end,clock.ElapsedMilliseconds+250);
        }
        if(next!=null) {
          IntPtr cancel=Cancellation();Request resolve=Ask(next,resolved);
          if(DnsServiceResolve(ref resolve,cancel)==PENDING) resolving.Add(cancel);
          continue;
        }
        changed.WaitOne((int)Math.Max(1,Math.Min(end-clock.ElapsedMilliseconds,250)));
      }
      lock(gate) return new List<Dictionary<string,object>>(found);
    } finally {
      DnsServiceBrowseCancel(browsing);
      foreach(IntPtr cancel in resolving) DnsServiceResolveCancel(cancel);
      GC.KeepAlive(browsed);GC.KeepAlive(resolved);
    }
  }
}
`;
