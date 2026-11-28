/** macOS Crashpad's setsid intermediate exits before its reporter, so the
 * reporter's process group need not have a live leader. Identify each owned
 * reporter by this invocation's private stderr socket before closing Chrome. */
import {execFileSync} from 'node:child_process';

const inspect=(command,args)=>{
  try{return execFileSync(command,args,{encoding:'utf8',maxBuffer:8*1024*1024,timeout:3000});}
  catch(error){if(error.status===1)return '';throw new Error('Owned browser metadata inspection failed'+(error.code?` (${error.code})`:''));}
};
function descriptors(output) {
  const records=[];let record=null;
  for(const line of [...output.split('\n'),'p0']) {
    if(line.startsWith('p')){if(record)records.push(record);record={pid:Number(line.slice(1))};}
    else if(record&&line.startsWith('c'))record.command=line.slice(1);
    else if(record&&line.startsWith('t'))record.type=line.slice(1);
    else if(record&&line.startsWith('n'))record.endpoint=line.slice(1);
  }
  return records;
}
const fdArgs=pid=>['-n','-P','-a',...(pid?['-p',String(pid)]:[]),'-d','2','-F','pcftn'],
  identityArgs=pid=>['-ww','-p',String(pid),'-o','pid=,ppid=,pgid=,lstart=,comm='];

export function closeOwnedCrashpad(child,isExited,record,{platform=process.platform,read=inspect,kill=process.kill}={}) {
  const live=()=>child?.pid&&child.exitCode==null&&child.signalCode==null&&!isExited();
  if(platform!=='darwin'||!live())return;
  const own=descriptors(read('lsof',fdArgs(child.pid))).find(entry=>entry.pid===child.pid),
    // Darwin does not emit a D field for Unix sockets. Their n field carries
    // the peer endpoint shared by the browser and its inheriting reporter.
    socket=own?.type==='unix'&&/^->0x[0-9a-f]+$/i.test(own.endpoint||'')&&own.endpoint;
  if(!socket)return;
  const reporters=descriptors(read('lsof',fdArgs())).filter(entry=>entry.pid!==child.pid&&
    entry.type==='unix'&&entry.endpoint===socket&&entry.command?.startsWith('chrome_cr'));
  const seen=new Set();
  for(const reporter of reporters) {
    if(seen.has(reporter.pid))continue;
    seen.add(reporter.pid);
    if(!live())return;
    const original=read('ps',identityArgs(reporter.pid)).trim(),fields=original.split(/\s+/);
    if(Number(fields[0])!==reporter.pid||![1,child.pid].includes(Number(fields[1]))||
      !Number(fields[2])||!original.endsWith('/chrome_crashpad_handler'))continue;
    const current=descriptors(read('lsof',fdArgs(reporter.pid))).find(entry=>entry.pid===reporter.pid);
    // Recheck both the private endpoint and process birth/executable identity.
    // A PID alone, including one captured before the browser exits, is not proof.
    if(!current||current.type!=='unix'||current.endpoint!==socket||read('ps',identityArgs(reporter.pid)).trim()!==original||!live())continue;
    // This is a freshly verified process, not a fallback to a remembered PID
    // or a signal to the intermediate's now-unowned former process group.
    try{record('crashpad:SIGKILL');kill(reporter.pid,'SIGKILL');}
    catch(error){if(!['ESRCH','EPERM'].includes(error.code))throw error;record('crashpad:'+error.code);}
  }
}
