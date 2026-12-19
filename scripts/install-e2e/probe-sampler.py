import importlib.util,subprocess,sys,time,os
from pathlib import Path
s=importlib.util.spec_from_file_location('c',sys.argv[1]+'/macos-variants-command.py');c=importlib.util.module_from_spec(s);s.loader.exec_module(c)
out=subprocess.run(['pgrep','-f','dns-sink.py'],capture_output=True,text=True).stdout.split()
print('[probe] sink',out,'self',os.getpid(),flush=True)
log=Path(sys.argv[2])/'probe.log';seen=0;parent=os.getppid()
while os.getppid()==parent:
    if log.exists():
        lines=log.read_text().splitlines()
        for line in lines[seen:]:print(line,flush=True)
        seen=len(lines)
    try:
        rows=c.process_table();me=set()
        for pid,d,row in c.owned_processes(parent):
            me.add(row['command']+' '+row['cpu'])
        skip=('bash','Python','Python ','ps','awk')
        print('[probe]',time.strftime('%T',time.gmtime()),'maxpid',max(rows),'|',' ; '.join(sorted(x for x in me if not x.startswith(skip)))[:600],flush=True)
    except Exception as e:print('[probe] err',type(e).__name__,flush=True)
    time.sleep(3)
