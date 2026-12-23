// A display of a bench computer: just enough of the X protocol to be looked at. It has a size, a window manager and
// the titles of the windows that are open on it. Nothing is ever drawn.
import {once} from 'node:events';
import {rmSync} from 'node:fs';
import {createServer} from 'node:net';

const pad=n=>n+3&~3,ROOT=0x100,MANAGER=0x200,FIRST=0x1000;
export class Display{
  /** `titles` gives the titles of the open windows at the moment of the question. */
  constructor({path,width=1920,height=1200,manager='Xfwm4',titles=()=>[]}){
    Object.assign(this,{path,width,height,manager,titles});
    this.atoms=['','','','','','','','','','','','','','','','','','','','','','','','','','','','','','','','','','','','','','','','WM_NAME',
      '_NET_WM_NAME','_NET_SUPPORTING_WM_CHECK','_NET_CLIENT_LIST'];
    this.server=createServer(s=>this.#serve(s));
    this.sockets=new Set();
  }
  async open(){rmSync(this.path,{force:true});this.server.listen(this.path);await once(this.server,'listening');return this;}
  close(){for(const s of this.sockets)s.destroy();this.server.close();}
  #serve(s){
    let held=Buffer.alloc(0),hello=false,seq=0;
    this.sockets.add(s);s.on('close',()=>this.sockets.delete(s));s.on('error',()=>{});
    s.on('data',d=>{
      held=Buffer.concat([held,d]);
      if(!hello){
        if(held.length<12)return;
        if(held[0]!==0x6c)return s.destroy();
        const need=12+pad(held.readUInt16LE(6))+pad(held.readUInt16LE(8));
        if(held.length<need)return;
        held=held.subarray(need);hello=true;s.write(this.#setup());
      }
      while(held.length>=4){
        const length=held.readUInt16LE(2)*4;
        if(length<4||held.length<length)return;
        s.write(this.#answer(held.subarray(0,length),++seq&0xffff));
        held=held.subarray(length);
      }
    });
  }
  #setup(){
    const vendor=Buffer.from('The X.Org Foundation'),body=Buffer.alloc(32+pad(vendor.length)+8+40),at=32+pad(vendor.length)+8;
    body.writeUInt16LE(vendor.length,16);body.writeUInt16LE(65535,18);body[20]=1;body[21]=1;body[26]=8;body[27]=255;
    vendor.copy(body,32);
    body.writeUInt32LE(ROOT,at);body.writeUInt16LE(this.width,at+20);body.writeUInt16LE(this.height,at+22);body[at+38]=24;
    const head=Buffer.alloc(8);head[0]=1;head.writeUInt16LE(11,2);head.writeUInt16LE(body.length/4,6);
    return Buffer.concat([head,body]);
  }
  #answer(q,seq){
    const reply=(format,extra=Buffer.alloc(0),fill=()=>{})=>{
      const b=Buffer.alloc(32+pad(extra.length));
      b[0]=1;b[1]=format;b.writeUInt16LE(seq,2);b.writeUInt32LE(pad(extra.length)/4,4);fill(b);extra.copy(b,32);
      return b;
    };
    if(q[0]===16){
      const name=q.toString('latin1',8,8+q.readUInt16LE(4));
      let i=this.atoms.indexOf(name);
      if(i<0&&!q[1]){this.atoms.push(name);i=this.atoms.length-1;}
      return reply(0,undefined,b=>b.writeUInt32LE(Math.max(0,i),8));
    }
    if(q[0]===20){
      const window=q.readUInt32LE(4),name=this.atoms[q.readUInt32LE(8)],titles=this.titles();
      const numbers=list=>{const b=Buffer.alloc(list.length*4);list.forEach((n,i)=>b.writeUInt32LE(n,i*4));return [32,b];};
      const [format,data]=name==='_NET_SUPPORTING_WM_CHECK'&&this.manager?numbers([MANAGER])
        :name==='_NET_CLIENT_LIST'&&window===ROOT?numbers(titles.map((_,i)=>FIRST+i))
        :name==='_NET_WM_NAME'&&window===MANAGER&&this.manager?[8,Buffer.from(this.manager)]
        :name==='_NET_WM_NAME'&&titles[window-FIRST]!==undefined?[8,Buffer.from(titles[window-FIRST])]:[0,Buffer.alloc(0)];
      return reply(format,data,b=>{b.writeUInt32LE(format?1:0,8);b.writeUInt32LE(format?data.length/(format/8):0,16);});
    }
    const no=Buffer.alloc(32);no[1]=17;no.writeUInt16LE(seq,2);no[10]=q[0];
    return no;
  }
}
