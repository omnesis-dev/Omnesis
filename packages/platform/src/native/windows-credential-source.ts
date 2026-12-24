// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Generic credentials in the signed-in user's Credential Manager vault. */
export const WINDOWS_CREDENTIAL_NATIVE_SOURCE = String.raw`
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

public static class OmnesisCredential {
  const uint GENERIC=1,PERSIST_LOCAL_MACHINE=2;
  const int NOT_FOUND=1168,ALREADY_EXISTS=183;
  [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct Credential {
    public uint flags,type; public string target,comment; public long written;
    public uint size; public IntPtr blob; public uint persist,attributeCount; public IntPtr attributes;
    public string alias,user;
  }
  [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CredReadW(string target,uint type,uint flags,out IntPtr credential);
  [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CredWriteW(ref Credential credential,uint flags);
  [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CredDeleteW(string target,uint type,uint flags);
  [DllImport("advapi32.dll")] static extern void CredFree(IntPtr credential);

  static byte[] Find(string target) {
    IntPtr pointer;
    if(!CredReadW(target,GENERIC,0,out pointer)) {
      int code=Marshal.GetLastWin32Error();
      if(code==NOT_FOUND) return null;
      throw new Win32Exception(code);
    }
    try {
      Credential found=(Credential)Marshal.PtrToStructure(pointer,typeof(Credential));
      byte[] value=new byte[found.size];
      if(found.size>0) Marshal.Copy(found.blob,value,0,value.Length);
      return value;
    } finally {CredFree(pointer);}
  }
  public static byte[] Read(string target) {
    OmnesisPrivateFile.Stage="credential-read";
    byte[] value=Find(target);
    if(value==null) throw new Win32Exception(NOT_FOUND);
    return value;
  }
  // Presence alone: the value never leaves this process.
  public static void Probe(string target) {
    byte[] value=Read(target); Array.Clear(value,0,value.Length);
  }
  public static void Write(string target,string user,string text,bool replace) {
    OmnesisPrivateFile.Stage="credential-write";
    byte[] value=new UTF8Encoding(false,true).GetBytes(text);
    IntPtr blob=Marshal.AllocHGlobal(value.Length);
    string name;
    using(SHA256 hash=SHA256.Create()) name=BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(target))).Replace("-","");
    // CredWrite has no create-only form, so this makes check-then-write one step between writers.
    using(Mutex mutex=new Mutex(false,"Local\\OmnesisCredential-"+name)) {
      bool held=false;
      try {
        try {held=mutex.WaitOne(5000);} catch(AbandonedMutexException) {held=true;}
        if(!held) throw new Win32Exception(1460);
        if(!replace) {
          byte[] existing=Find(target);
          if(existing!=null) {Array.Clear(existing,0,existing.Length); throw new Win32Exception(ALREADY_EXISTS);}
        }
        Marshal.Copy(value,0,blob,value.Length);
        Credential entry=new Credential();
        entry.type=GENERIC;entry.target=target;entry.user=user;entry.persist=PERSIST_LOCAL_MACHINE;
        entry.size=(uint)value.Length;entry.blob=blob;
        if(!CredWriteW(ref entry,0)) throw new Win32Exception(Marshal.GetLastWin32Error());
      } finally {
        if(held) mutex.ReleaseMutex();
        for(int index=0;index<value.Length;index++) Marshal.WriteByte(blob,index,0);
        Marshal.FreeHGlobal(blob); Array.Clear(value,0,value.Length);
      }
    }
  }
  public static void Delete(string target) {
    OmnesisPrivateFile.Stage="credential-delete";
    if(!CredDeleteW(target,GENERIC,0)) throw new Win32Exception(Marshal.GetLastWin32Error());
  }
}
`;
