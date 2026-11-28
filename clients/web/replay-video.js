/** Local browser recording of the rendered field and its replay HUD. */
import {nativeLifePointPopupPose} from './duel-native-motion.js';
export function replayVideoType(Recorder=globalThis.MediaRecorder) {
  if(!Recorder)return null;
  return ['video/webm;codecs=vp9','video/webm;codecs=vp8','video/webm','video/mp4;codecs=avc1.42E01E','video/mp4']
    .find(type=>Recorder.isTypeSupported?.(type))||null;
}

export function recordReplayVideo(source,{getFrame,fps=30,onState,audioStream,document:doc=globalThis.document}={}) {
  const mimeType=replayVideoType();
  if(!source?.captureStream||!mimeType)throw new Error('当前浏览器不支持录制视频，请使用 Chrome、Edge 或 Safari。');
  const canvas=doc.createElement('canvas');canvas.width=source.width;canvas.height=source.height;
  const context=canvas.getContext('2d');
  if(!context)throw new Error('无法创建视频画面，请重试。');
  const stream=canvas.captureStream(fps),chunks=[],ownedTracks=new Set(stream.getTracks());
  let recorder,raf=0,finished=false,started=false,settled=false,resolveReady,rejectReady;
  const scale=canvas.width/1920;
  function cleanup() {
    if(finished)return;
    finished=true;cancelAnimationFrame(raf);
    for(const track of ownedTracks)track.stop();
    if(started)onState?.(false);
  }
  function stopRecorder() {if(recorder?.state!=='inactive')try{recorder?.stop();}catch{}}
  function fail(error) {
    if(settled)return;
    settled=true;rejectReady(error);cleanup();stopRecorder();
  }
  function draw() {
    if(finished)return;
    context.drawImage(source,0,0,canvas.width,canvas.height);
    const rect=source.getBoundingClientRect?.();
    if(rect?.width&&rect?.height)for(const overlay of source.parentElement?.parentElement?.querySelectorAll?.('.native-summon-overlay canvas')||[]) {
      const bounds=overlay.getBoundingClientRect();
      if(bounds.width&&bounds.height)context.drawImage(overlay,(bounds.left-rect.left)*canvas.width/rect.width,(bounds.top-rect.top)*canvas.height/rect.height,bounds.width*canvas.width/rect.width,bounds.height*canvas.height/rect.height);
    }
    const frame=getFrame?.();
    const viewer=Number(frame?.board?.viewer_side)===1?1:0;
    context.save();context.scale(scale,scale);
    const height=canvas.height/scale;
    for(let i=0;i<(frame?.players?.length||0);i++) {
      const near=i===viewer,p=frame.players[i],x=near?30:1450,y=near?height-138:22;
      context.fillStyle='rgba(10,24,41,.92)';context.fillRect(x,y,440,100);
      context.strokeStyle='#8998a9';context.lineWidth=1;context.strokeRect(x,y,440,100);
      context.fillStyle='#edf4fa';context.font='22px FightClientMedium, sans-serif';context.fillText(p.name||`玩家 ${i+1}`,x+20,y+29);
      context.fillStyle='#c4a665';context.font='18px FightClientMedium, sans-serif';context.fillText('LP',x+20,y+77);
      context.fillStyle='#ffffff';context.font='40px FightClientLP, sans-serif';context.fillText(String(p.lp??8000),x+70,y+78);
    }
    for(const popup of frame?.life_point_popups||[]) {
      const pose=nativeLifePointPopupPose(Number(popup.player)===viewer?0:1,popup.delta,popup.elapsed,1920,height,popup.scene_feedback);
      if(!pose.visible)continue;
      context.save();context.translate(pose.x,pose.y);context.scale(pose.scale,pose.scale);context.globalAlpha=pose.opacity;
      context.textAlign='center';context.textBaseline='middle';context.fillStyle=pose.color;context.font=`700 ${pose.fontSize}px FightClientLP, sans-serif`;context.fillText(pose.text,0,0);context.restore();
    }
    if(frame){context.textAlign='center';context.font='20px FightClientMedium,sans-serif';context.fillStyle='#ffffff';context.fillText(`第 ${frame.turn||1} 回合 · ${frame.phase||''}`,960,38);}
    context.restore();raf=requestAnimationFrame(()=>{try{draw();}catch(error){fail(error);}});
  }
  try {
    for(const track of audioStream?.getAudioTracks?.()||[]) {
      const clone=track.clone();ownedTracks.add(clone);stream.addTrack(clone);
    }
    recorder=new MediaRecorder(stream,{mimeType,videoBitsPerSecond:8_000_000});
    const ready=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});
    recorder.ondataavailable=event=>{if(event.data?.size)chunks.push(event.data);};
    recorder.onerror=event=>fail(event.error||new Error('视频录制失败'));
    recorder.onstop=()=>{
      if(settled)return;
      settled=true;cleanup();resolveReady({blob:new Blob(chunks,{type:mimeType}),extension:mimeType.includes('mp4')?'mp4':'webm'});
    };
    draw();recorder.start(1000);started=true;onState?.(true);
    return {ready,stop(){if(recorder.state!=='inactive')recorder.stop();},cancel(){stopRecorder();cleanup();},canvas};
  } catch(error) {cleanup();stopRecorder();throw error;}
}

/** A deck is complete only when the recording actually contains all codes. */
export function replayDecks(record) {
  const declared=Array.isArray(record?.decks)?record.decks:[];
  return (record?.players||[]).map((player,index)=>{
    const deck=declared[index];
    if(!deck||!Array.isArray(deck.main)||!Array.isArray(deck.extra))return null;
    if(![...deck.main,...deck.extra,...(deck.side||[])].every(code=>Number.isInteger(Number(code))&&Number(code)>0))return null;
    return {...deck,main:deck.main.map(Number),extra:deck.extra.map(Number),side:(deck.side||[]).map(Number)};
  });
}

export function replayHasGodView(record) {
  return record?.omniscient_available===true&&Array.isArray(record.omniscient_frames)&&record.omniscient_frames.length>0
    &&record.omniscient_frames.every(frame=>frame?.players?.length>=2);
}
