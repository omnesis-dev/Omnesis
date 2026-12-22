// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** An exclusive claim on one file, held for as long as the caller keeps the input open. */
export const WINDOWS_CLAIM_GUARD_NATIVE_SOURCE = String.raw`
using System;
using System.Collections.Generic;
using System.IO;
using System.Threading;

public static class OmnesisClaimGuard {
  const int SHARING_VIOLATION=32,LOCK_VIOLATION=33;
  static FileStream Claim(string path) {
    for(;;) {
      try {return File.Open(path,FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None);}
      catch(IOException error) {
        int code=error.HResult&65535;
        if(code!=SHARING_VIOLATION && code!=LOCK_VIOLATION) throw;
      }
      Thread.Sleep(50);
    }
  }
  /** Samples creation times while the claim is held; an unknown process has none. */
  public static void Hold(string path,Func<IEnumerable<uint>> pids,Action<Dictionary<string,object>> ready) {
    OmnesisPrivateFile.Stage="claim-guard";
    using(Claim(path)) {
      Dictionary<string,object> births=new Dictionary<string,object>();
      foreach(uint pid in pids()) births[pid.ToString(System.Globalization.CultureInfo.InvariantCulture)]=OmnesisProcessMetadata.CreationTicks(pid);
      ready(births);
      Stream input=Console.OpenStandardInput();byte[] ignored=new byte[256];
      while(input.Read(ignored,0,ignored.Length)!=0) {}
    }
  }
}
`;
