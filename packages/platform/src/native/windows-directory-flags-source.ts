// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Which entries of a set of folders Windows marks as hidden, or as kept
 * elsewhere until something reads them. Listing a folder never opens the files
 * in it, so nothing is downloaded.
 */
export const WINDOWS_DIRECTORY_FLAGS_NATIVE_SOURCE = String.raw`
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;

public static class OmnesisDirectoryFlags {
  const uint HIDDEN=0x2,DIRECTORY=0x10,OFFLINE=0x1000,RECALL_ON_OPEN=0x40000,RECALL_ON_DATA_ACCESS=0x400000,LARGE_FETCH=2;
  const int BASIC=1,NO_MORE_FILES=18;
  const sbyte EXPOSE_PLACEHOLDERS=2;
  static readonly IntPtr INVALID=new IntPtr(-1);
  [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct Entry {
    public uint attributes;
    public System.Runtime.InteropServices.ComTypes.FILETIME created,accessed,written;
    public uint sizeHigh,sizeLow,reserved0,reserved1;
    [MarshalAs(UnmanagedType.ByValTStr,SizeConst=260)] public string name;
    [MarshalAs(UnmanagedType.ByValTStr,SizeConst=14)] public string alternate;
  }
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr FindFirstFileExW(string path,int level,out Entry entry,int search,IntPtr filter,uint flags);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool FindNextFileW(IntPtr find,out Entry entry);
  [DllImport("kernel32.dll")] static extern bool FindClose(IntPtr find);
  [DllImport("ntdll.dll")] static extern sbyte RtlSetProcessPlaceholderCompatibilityMode(sbyte mode);

  static string Extended(string path) {
    if(path.StartsWith(@"\\?\",StringComparison.Ordinal)) return path;
    return path.StartsWith(@"\\",StringComparison.Ordinal)?@"\\?\UNC\"+path.Substring(2):@"\\?\"+path;
  }
  static Dictionary<string,object> List(string path) {
    List<string> hidden=new List<string>(),online=new List<string>();
    Dictionary<string,object> result=new Dictionary<string,object>();
    Entry entry;
    IntPtr find=FindFirstFileExW(Path.Combine(Extended(path),"*"),BASIC,out entry,0,IntPtr.Zero,LARGE_FETCH);
    if(find==INVALID) {result["error"]=Marshal.GetLastWin32Error();return result;}
    try {
      for(;;) {
        if(entry.name!="." && entry.name!="..") {
          if((entry.attributes&HIDDEN)!=0) hidden.Add(entry.name);
          else if((entry.attributes&DIRECTORY)==0 && (entry.attributes&(OFFLINE|RECALL_ON_OPEN|RECALL_ON_DATA_ACCESS))!=0) online.Add(entry.name);
        }
        if(FindNextFileW(find,out entry)) continue;
        int error=Marshal.GetLastWin32Error();
        if(error==NO_MORE_FILES) break;
        result["error"]=error;return result;
      }
    } finally {FindClose(find);}
    result["hidden"]=hidden;result["onlineOnly"]=online;
    return result;
  }
  public static List<Dictionary<string,object>> Read(object[] paths) {
    OmnesisPrivateFile.Stage="directory-flags";
    // Windows may present a cloud file to this process as an ordinary one.
    if(RtlSetProcessPlaceholderCompatibilityMode(EXPOSE_PLACEHOLDERS)<0) throw new InvalidOperationException();
    List<Dictionary<string,object>> results=new List<Dictionary<string,object>>();
    foreach(object item in paths) {
      string path=item as string;
      if(path==null) throw new InvalidDataException();
      results.Add(List(path));
    }
    return results;
  }
}
`;
