// MediaRecorder writes WebM files that do not say how long they are: players show no length.
// Adds the Duration element at the end of the Info block. Anything unexpected is left as it came.
export async function withDuration(blob,seconds){
  if(!blob.type.includes("webm"))return blob;
  const head=new Uint8Array(await blob.slice(0,1024).arrayBuffer());
  const find=(...id)=>head.findIndex((_,i)=>id.every((byte,k)=>head[i+k]===byte));
  const info=find(0x15,0x49,0xa9,0x66),size=(head[info+4]??0)-0x80;
  // A SeekHead (11 4D 9B 74) holds positions that the insertion would shift.
  if(info<0||size<0||size+11>0x7e||find(0x11,0x4d,0x9b,0x74)>=0)return blob;
  const end=info+5+size;
  if(head.subarray(info+5,end).some((byte,i,all)=>byte===0x44&&all[i+1]===0x89))return blob;
  // Counted in ticks of one millisecond, the scale of these files.
  const duration=new DataView(new ArrayBuffer(11));
  duration.setUint16(0,0x4489);duration.setUint8(2,0x88);duration.setFloat64(3,seconds*1000);
  head[info+4]=0x80+size+11;
  return new Blob([head.subarray(0,end),duration.buffer,blob.slice(end)],{type:blob.type});
}
