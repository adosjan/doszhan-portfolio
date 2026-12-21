// Optional local inference. Download only after an explicit opt-in.
let engine, context, playing;
const model="open-world-group/Supertonic-3-ONNX";
export async function prepareVoice(){
  context??=new AudioContext();
  await context.resume();
  if(!engine)engine=(async()=>{
    const {pipeline,env}=await import("https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.4.0-next.1");
    env.allowLocalModels=false;
    env.backends.onnx.wasm.numThreads=1;
    return pipeline("text-to-speech",model,{device:"wasm",dtype:{
      text_encoder:"fp32",latent_denoiser:"q8",voice_decoder:"fp32"
    }});
  })().catch(e=>{engine=null;throw e});
  return engine;
}
export function cancelVoice(){
  if(playing){playing.stop();playing=null}
}
export async function renderVoice(text,lang,current){
  const tts=await prepareVoice();
  if(!current())return;
  const words=text.replace(/[<>]/g,"").replaceAll("₸",lang==="ru"?" тенге":" tenge").split(/\s+/);
  let part="";
  for(const word of [...words,""]){
    if(part&&(part.length+word.length>280||!word)){
      if(!current())return;
      const result=await tts("<"+lang+">"+part+"</"+lang+">",{
        speaker_embeddings:"https://huggingface.co/"+model+"/resolve/main/voices/F1.bin",
        num_inference_steps:5,speed:1.05
      });
      if(!current())return;
      const buffer=context.createBuffer(1,result.audio.length,result.sampling_rate);
      buffer.copyToChannel(result.audio,0);
      playing=context.createBufferSource();
      playing.buffer=buffer;
      playing.connect(context.destination);
      document.body.classList.add("speaking");
      await new Promise(resolve=>{playing.onended=resolve;playing.start()});
      if(!current())return;
      document.body.classList.remove("speaking");
      part="";
    }
    part=(part+" "+word).trim();
  }
}
