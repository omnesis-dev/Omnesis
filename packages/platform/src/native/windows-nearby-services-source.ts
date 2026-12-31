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
  const int PENDING=9506,FREE_LIST=1,ADDRESS=1,POINTER=12,TEXT=16,SERVICE=33;
  const int MAX_SERVICES=16,MAX_RECORDS=256,MAX_TEXT=8,MAX_LENGTH=256,GRACE_MS=250;
  delegate void Browsed(uint status,IntPtr context,IntPtr records);
  delegate void Resolved(uint status,IntPtr context,IntPtr instance);
  [StructLayout(LayoutKind.Sequential)] struct Request {
    public uint version,adapter;public IntPtr name,callback,context;
  }
  [StructLayout(LayoutKind.Sequential)] struct Record {
    public IntPtr next,name;public ushort type,length;public uint flags,ttl,reserved;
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
  static readonly HashSet<string> kinds=new HashSet<string>();
  static readonly AutoResetEvent changed=new AutoResetEvent(false);
  static uint failure;

  // An announcement is somebody else's text. Whatever is too long is left out, never shortened.
  static string Text(IntPtr value) {
    if(value==IntPtr.Zero) return null;
    string text=Marshal.PtrToStringUni(value);
    return text.Length>MAX_LENGTH ? null : text;
  }
  static void Add(string name,string type,object data) {
    if(name==null || data==null || found.Count>=MAX_RECORDS) return;
    Dictionary<string,object> record=new Dictionary<string,object>();
    record["name"]=name;record["type"]=type;record["data"]=data;
    found.Add(record);kinds.Add(type);
  }
  static object Target(string host,int port) {
    if(host==null) return null;
    Dictionary<string,object> target=new Dictionary<string,object>();target["target"]=host;target["port"]=port;return target;
  }
  static string Address(IntPtr at) {
    byte[] bytes=new byte[4];Marshal.Copy(at,bytes,0,4);return new IPAddress(bytes).ToString();
  }
  static void OnBrowsed(uint status,IntPtr context,IntPtr records) {
    lock(gate) {
      if(status!=0) failure=status;
      int count=0,start=Marshal.SizeOf(typeof(Record));
      for(IntPtr at=records;at!=IntPtr.Zero && count++<MAX_RECORDS;) {
        Record record=(Record)Marshal.PtrToStructure(at,typeof(Record));
        string name=Text(record.name);
        // A departing service is announced once more with no time left.
        if(record.ttl!=0) {
          if(record.type==POINTER) {
            string service=Text(Marshal.ReadIntPtr(at,start));
            if(service!=null && seen.Count<MAX_SERVICES && seen.Add(service)) waiting.Enqueue(service);
            Add(name,"PTR",service);
          } else if(record.type==SERVICE) {
            Add(name,"SRV",Target(Text(Marshal.ReadIntPtr(at,start)),(ushort)Marshal.ReadInt16(at,start+IntPtr.Size+4)));
          } else if(record.type==TEXT) {
            List<string> items=new List<string>();int length=Marshal.ReadInt32(at,start);
            for(int index=0;index<Math.Min(length,MAX_TEXT);index++) {
              string item=Text(Marshal.ReadIntPtr(at,start+IntPtr.Size*(index+1)));if(item!=null) items.Add(item);
            }
            Add(name,"TXT",items);
          } else if(record.type==ADDRESS) Add(name,"A",Address(new IntPtr(at.ToInt64()+start)));
        }
        at=record.next;
      }
    }
    if(records!=IntPtr.Zero) DnsFree(records,FREE_LIST);
    changed.Set();
  }
  // Completes a service whose announcement came without its address.
  static void OnResolved(uint status,IntPtr context,IntPtr data) {
    if(status==0 && data!=IntPtr.Zero) {
      Instance instance=(Instance)Marshal.PtrToStructure(data,typeof(Instance));
      string name=Text(instance.name),host=Text(instance.host);
      List<string> items=new List<string>();
      for(int index=0;index<Math.Min(instance.properties,MAX_TEXT) && instance.keys!=IntPtr.Zero && instance.values!=IntPtr.Zero;index++) {
        string key=Text(Marshal.ReadIntPtr(instance.keys,index*IntPtr.Size)),value=Text(Marshal.ReadIntPtr(instance.values,index*IntPtr.Size));
        if(key!=null && value!=null) items.Add(key+"="+value);
      }
      lock(gate) {
        Add(name,"SRV",Target(host,instance.port));Add(name,"TXT",items);
        if(instance.address4!=IntPtr.Zero) Add(host,"A",Address(instance.address4));
      }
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
  /** DNS records about the services: after the milliseconds given, or a moment after one of each kind. */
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
          else if(end==milliseconds && kinds.IsSupersetOf(new string[]{"PTR","SRV","TXT","A"})) end=Math.Min(end,clock.ElapsedMilliseconds+GRACE_MS);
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
