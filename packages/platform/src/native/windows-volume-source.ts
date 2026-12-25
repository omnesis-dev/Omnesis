// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Facts about the volume that holds an existing folder, mounted folders included. */
export const WINDOWS_VOLUME_NATIVE_SOURCE = String.raw`
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class OmnesisVolume {
  const uint REMOTE=4,PERSISTENT_ACLS=8;
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool GetVolumePathNameW(string path,StringBuilder root,uint length);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern uint GetDriveTypeW(string root);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool GetVolumeInformationW(string root,StringBuilder name,uint nameLength,IntPtr serial,IntPtr component,out uint flags,StringBuilder format,uint formatLength);

  public static Dictionary<string,object> Describe(string path) {
    OmnesisPrivateFile.Stage="volume";
    StringBuilder root=new StringBuilder(32768),format=new StringBuilder(261);
    if(!GetVolumePathNameW(path,root,(uint)root.Capacity)) throw new Win32Exception(Marshal.GetLastWin32Error());
    uint flags;
    if(!GetVolumeInformationW(root.ToString(),null,0,IntPtr.Zero,IntPtr.Zero,out flags,format,(uint)format.Capacity)) throw new Win32Exception(Marshal.GetLastWin32Error());
    Dictionary<string,object> result=new Dictionary<string,object>();
    result["remote"]=GetDriveTypeW(root.ToString())==REMOTE;
    result["accessLists"]=(flags&PERSISTENT_ACLS)!=0;
    result["format"]=format.ToString();
    return result;
  }
}
`;
