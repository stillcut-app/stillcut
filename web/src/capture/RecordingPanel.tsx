import {useEffect,useRef,useState} from 'react'
import {ArrowRight,AudioLines,MousePointer2,Play,RotateCcw,ScanSearch} from 'lucide-react'
import {Toggle} from '@base-ui/react/toggle'
import {ToggleGroup} from '@base-ui/react/toggle-group'
import {Preview} from '../engine/preview'
import {loadMedia} from '../engine/media'
import {pointers} from '../engine/pointer'
import type {Media} from '../engine/model'
import {trackedProject} from './composite'
import type {RecorderState} from './controller'
import {neutralEffects,normalizeEffects} from './effects'
import type {RecordingEffects} from './types'
import {PanelHeader,Row,Switch,Inputs} from './Panels'
import {supportsCamera} from './web'
import './effects.css'

type Props={state:RecorderState}
type Tab='motion'|'cursor'|'audio'

function Demo({state}:{state:RecorderState}){
 const ref=useRef<HTMLCanvasElement>(null)
 const [demo,attach]=useState<{preview:Preview;media:Media}>()
 const [failed,fail]=useState(false)
 const {autoZoom,trackCursor,trackClicks,effects}=state.options
 useEffect(()=>{
   const abort=new AbortController()
   let release:(()=>void)|undefined
   void loadMedia('/summit.webp',false,abort.signal).then(media=>{
     if(abort.signal.aborted||!ref.current){media.dispose();return}
     const preview=new Preview(ref.current,media,undefined,()=>fail(true))
     release=()=>{preview.dispose();media.dispose()}
     attach({preview,media})
   }).catch(()=>{if(!abort.signal.aborted)fail(true)})
   return ()=>{abort.abort();release?.()}
 },[])
 useEffect(()=>{
   if(!demo)return
   const fx=normalizeEffects(effects)
   const clicked={time:.76,x:.67,y:.51}
   const end=clicked.time+fx.hold+.54
   const doc=trackedProject({...demo.media,video:true,duration:end},{
     effects:fx,
     points:autoZoom?[clicked]:undefined,
     clicks:trackClicks?[clicked]:undefined,
     cursorPath:trackCursor?[{time:0,x:.3,y:.55},{...clicked,time:.66},
       {...clicked,time:end-.52},{time:end,x:.5,y:.62}]:undefined
   })
   doc.crop={x:0,y:.30,width:1,height:.42}
   demo.preview.update(doc)
   if(!demo.preview.playing)demo.preview.seek(.66)
 },[demo,autoZoom,trackClicks,trackCursor,effects])
 return <button className="cr-fx-demo" type="button" disabled={!demo||failed}
   onClick={()=>{demo?.preview.seek(0);demo?.preview.play()}} aria-label="Preview recording effects">
   <canvas ref={ref} aria-hidden="true"/>
   <span><Play size={11} fill="currentColor"/>{failed?'Sample unavailable':'Preview'}</span>
 </button>
}

type Knob='zoom'|'hold'|'ease'|'blur'|'volume'|'size'|'smoothing'
function Control({label,k,min,max,step=1,unit='%',fx,update}:{label:string;k:Knob;min:number;max:number;step?:number;unit?:string;fx:RecordingEffects;update:(fx:Partial<RecordingEffects>)=>void}){
 const value=fx[k]
 return <label className="cr-fx-level">
   <span>{label}</span>
   <input type="range" min={min} max={max} step={step} value={value}
     aria-label={label} aria-valuetext={value+unit}
     onChange={e=>update({[k]:e.currentTarget.valueAsNumber})}/>
   <output>{value}{unit}</output>
 </label>
}

export default function EffectsPanel({state}:Props){
 const {options,update,caps,native}=state
 const stable=native&&(options.source==='display'||options.source==='area')
 const canZoom=stable&&caps?.supportsAutoZoom
 const cursor=stable&&caps?.supportsCursorPath
 const clicks=stable&&caps?.supportsClickPoints
 const [tab,set]=useState<Tab>('motion')
 const motion=tab==='motion'
 const fx=normalizeEffects(options.effects)
 const change=(patch:Partial<RecordingEffects>)=>update({effects:normalizeEffects({...fx,...patch})})
 const common={fx,update:change}
 const reset=()=>{
   if(tab==='audio')change({volume:100})
   else if(motion)change({blur:0,zoom:neutralEffects.zoom,hold:neutralEffects.hold,ease:neutralEffects.ease})
   else change({pointer:'classic',size:100,smoothing:35,halo:false,color:neutralEffects.color})
 }
 const tabs:[Tab,string,typeof MousePointer2][]=[['motion','Motion',ScanSearch]]
 if(cursor||clicks||options.source!=='camera'&&caps?.supportsCursorToggle!==false)tabs.push(['cursor','Cursor',MousePointer2])
 tabs.push(['audio','Audio',AudioLines])
 return <section className="cr-panel cr-fx-panel" aria-label="Recording effects">
   <PanelHeader title="Recording effects" back={()=>state.setPane('main')}>
     <button type="button" className="cr-icon" onClick={reset} title="Reset values" aria-label="Reset values"><RotateCcw/></button>
   </PanelHeader>
   <ToggleGroup className="cr-fx-tabs" aria-label="Effect category" value={[tab]} onValueChange={([v])=>{if(v)set(v as Tab)}}>
     {tabs.map(([v,name,Icon])=><Toggle key={v} value={v}><Icon/>{name}</Toggle>)}
   </ToggleGroup>
   <div className="cr-option-list" key={tab}>
     {(motion?canZoom:tab==='cursor'&&(cursor||clicks))&&<Demo state={state}/>}
     {motion&&<>
        {canZoom?<Row name="Zoom on click" details="Save click positions for editable zooms.">
          <Switch title="Zoom on click" checked={options.autoZoom} onChange={autoZoom=>update({autoZoom})}/>
        </Row>:<p className="cr-fx-note">{native?'Choose Display or Area for click zooms on supported systems.':'For automatic click zooms, record a display or area in the desktop app.'} You can add zooms manually in the editor.</p>}
        {canZoom&&options.autoZoom&&<>
          <Control {...common} k="zoom" label="Zoom amount" min={1.1} max={4} step={.05} unit="×"/>
          <Control {...common} k="hold" label="Duration" min={.5} max={4} step={.1} unit="s"/>
          <Control {...common} k="ease" label="Ease time" min={.05} max={.8} step={.05} unit="s"/>
        </>}
        <Control {...common} k="blur" label="Motion blur" min={0} max={100}/>
        <small className="cr-fx-note">Motion blur follows camera moves. Still frames stay sharp.</small>
     </>}
     {tab==='cursor'&&<>
       {cursor&&<Row name="Editable cursor" details="Save cursor positions for this project.">
         <Switch title="Editable cursor" checked={!!options.trackCursor} onChange={trackCursor=>update({trackCursor})}/>
       </Row>}
       {!cursor||!options.trackCursor?<Row name="Show system cursor" details={native?undefined:'Some browsers always include the pointer.'}>
          <Switch title="Show system cursor" checked={options.cursor} onChange={cursor=>update({cursor})}/>
       </Row>:<>
         <div role="group" aria-label="Cursor design" className="cr-fx-shapes">
           {Object.entries(pointers).map(([v,p])=><button type="button" key={v} title={p.name} aria-label={p.name}
            aria-pressed={fx.pointer===v} onClick={()=>change({pointer:v as RecordingEffects['pointer']})}>
              <svg viewBox={v==='cross'||v==='spot'?'-22 -22 44 44':'-12 -6 44 44'} aria-hidden="true">
                <path d={p.d} stroke={p.stroke} fill={p.fill} color={fx.color} strokeLinejoin="round" strokeWidth="2"/>
              </svg>
           </button>)}
         </div>
         <Control {...common} k="size" label="Size" min={50} max={250} step={5}/>
         <Control {...common} k="smoothing" label="Smoothing" min={0} max={100} step={5}/>
         <Row name="Cursor halo"><Switch title="Cursor halo" checked={fx.halo} onChange={halo=>change({halo})}/></Row>
       </>}
       {clicks&&<Row name="Highlight clicks" details="Show a ring at saved click positions.">
          <Switch title="Highlight clicks" checked={!!options.trackClicks} onChange={trackClicks=>update({trackClicks})}/>
       </Row>}
       {((cursor&&options.trackCursor)||(clicks&&options.trackClicks))&&<Row name="Accent color"><input type="color" aria-label="Accent color" value={fx.color} onChange={e=>change({color:e.currentTarget.value})}/></Row>}
     </>}
     {tab==='audio'&&<>
        {(native?caps?.supportsMic:supportsCamera())&&<Row name="Microphone" details="Include your voice."><Switch title="Microphone" checked={options.mic} onChange={mic=>update({mic})}/></Row>}
        <Inputs state={state}/>
        {options.source!=='camera'&&(!native||caps?.supportsSystemAudio)&&<Row name="System audio" details={caps?.platform==='windows'?'All apps and notifications on the default output, even for one window.':native?'Include sound from your device.':'Enable sound in the sharing prompt too.'}>
          <Switch title="System audio" checked={options.systemAudio} onChange={systemAudio=>update({systemAudio})}/>
        </Row>}
        <Control {...common} k="volume" label="Output volume" min={0} max={200} step={5}/>
        <small className="cr-fx-note">Applies to the combined audio in your edit and export. You can adjust each clip in the editor. Original files keep the sound you record.</small>
     </>}
   </div>
   <button type="button" className="cr-primary" onClick={()=>state.setPane('main')}>Done <ArrowRight/></button>
 </section>
}
