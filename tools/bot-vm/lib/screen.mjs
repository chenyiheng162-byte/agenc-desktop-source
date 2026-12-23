// A terminal screen as text: the parts of the VT language that AgenC's owner screens and the usual tools use.
export class Screen{
  constructor(cols,rows){this.cols=cols;this.rows=rows;this.reset();}
  reset(){
    this.x=0;this.y=0;this.wrap=false;this.top=0;this.bottom=this.rows-1;this.alt=null;this.saved=null;
    this.modes=new Set([25]);this.rest='';this.lines=this.#blank();this.scrolled=[];this.title='';
    this.decoder=new TextDecoder();
  }
  #line(){return Array(this.cols).fill(' ');}
  #blank(){return Array.from({length:this.rows},()=>this.#line());}
  text(){return this.lines.map(l=>l.join('').trimEnd()).join('\n').trimEnd();}
  find(word){
    for(const [y,l] of this.lines.entries()){const x=l.join('').indexOf(word);if(x>=0)return {x:x+1+Math.floor(word.length/2),y:y+1};}
    return null;
  }
  resize(cols,rows){
    const old=this.lines;
    this.cols=cols;this.rows=rows;
    this.lines=this.#blank().map((l,y)=>l.map((c,x)=>old[y]?.[x]??c));
    this.top=0;this.bottom=rows-1;this.x=Math.min(this.x,cols-1);this.y=Math.min(this.y,rows-1);
  }
  #scroll(n=1){
    for(;n>0;n--){const [gone]=this.lines.splice(this.top,1);if(!this.alt&&this.top===0)this.scrolled.push(gone.join('').trimEnd());this.lines.splice(this.bottom,0,this.#line());}
    for(;n<0;n++){this.lines.splice(this.bottom,1);this.lines.splice(this.top,0,this.#line());}
  }
  #down(){if(this.y===this.bottom)this.#scroll();else if(this.y<this.rows-1)this.y++;}
  #put(c){
    if(this.wrap){this.x=0;this.#down();this.wrap=false;}
    this.lines[this.y][this.x]=c;
    if(this.x===this.cols-1)this.wrap=true;else this.x++;
  }
  /** Take output. Returns what a terminal would answer, if it was asked something. */
  write(data){
    let text=this.rest+(typeof data==='string'?data:this.decoder.decode(data,{stream:true}));
    this.rest='';
    let reply='';
    while(text){
      if(text[0]==='\x1b'){
        const m=/^\x1b(?:\[([<=>?]?)([0-9;:]*)([ -/]*)([@-~])|\]([^\x07\x1b]*)(?:\x07|\x1b\\)|([()*+])(.)|([^[\]()*+]))/s.exec(text);
        if(!m){this.rest=text.slice(0,4096);return reply;}
        text=text.slice(m[0].length);
        if(m[4])reply+=this.#control(m[1],m[2],m[4])??'';
        else if(m[5]!==undefined){const t=/^[02];(.*)$/s.exec(m[5]);if(t)this.title=t[1];}
        else if(m[8])this.#escape(m[8]);
        continue;
      }
      const c=String.fromCodePoint(text.codePointAt(0));
      text=text.slice(c.length);
      if(c==='\n'||c==='\v'||c==='\f'){this.#down();this.wrap=false;}
      else if(c==='\r'){this.x=0;this.wrap=false;}
      else if(c==='\b'){this.x=Math.max(0,this.x-1);this.wrap=false;}
      else if(c==='\t')this.x=Math.min(this.cols-1,(this.x>>3)+1<<3);
      else if(c>=' '&&c!=='\x7f')this.#put(c);
    }
    return reply;
  }
  #escape(c){
    if(c==='7')this.saved=[this.x,this.y];
    else if(c==='8')[this.x,this.y]=this.saved??[0,0];
    else if(c==='D')this.#down();
    else if(c==='E'){this.x=0;this.#down();}
    else if(c==='M'){if(this.y===this.top)this.#scroll(-1);else this.y=Math.max(0,this.y-1);}
    else if(c==='c')this.reset();
  }
  #control(mark,args,c){
    const n=args.split(/[;:]/).map(s=>s===''?undefined:Number(s)),a=n[0],one=Math.max(1,a??1);
    if(mark==='?'&&(c==='h'||c==='l')){
      for(const mode of n){
        if([1049,1047,47].includes(mode)){
          if(c==='h'&&!this.alt){this.alt={lines:this.lines,x:this.x,y:this.y};this.lines=this.#blank();}
          else if(c==='l'&&this.alt){({lines:this.lines,x:this.x,y:this.y}=this.alt);this.alt=null;}
        }
        if(c==='h')this.modes.add(mode);else this.modes.delete(mode);
      }
      return;
    }
    if(mark)return;
    if('ABCDEFGHfd`eaJKsuLMP@XSTr'.includes(c))this.wrap=false;
    const line=this.lines[this.y];
    const clamp=()=>{this.x=Math.max(0,Math.min(this.cols-1,this.x));this.y=Math.max(0,Math.min(this.rows-1,this.y));};
    const fill=(l,from,to)=>{for(let i=from;i<to;i++)l[i]=' ';};
    if(c==='A')this.y-=one;else if(c==='B'||c==='e')this.y+=one;else if(c==='C'||c==='a')this.x+=one;else if(c==='D')this.x-=one;
    else if(c==='E'){this.y+=one;this.x=0;}else if(c==='F'){this.y-=one;this.x=0;}
    else if(c==='G'||c==='`')this.x=one-1;else if(c==='d')this.y=one-1;
    else if(c==='H'||c==='f'){this.y=one-1;this.x=Math.max(1,n[1]??1)-1;}
    else if(c==='J'){
      if(!a)fill(line,this.x,this.cols);
      if(a===1)fill(line,0,this.x+1);
      this.lines.forEach((l,i)=>{if(a>=2||(!a&&i>this.y)||(a===1&&i<this.y))fill(l,0,this.cols);});
    }else if(c==='K')fill(line,a===1||a===2?0:this.x,a===1?this.x+1:this.cols);
    else if(c==='X')fill(line,this.x,Math.min(this.cols,this.x+one));
    else if(c==='P'){line.splice(this.x,one);while(line.length<this.cols)line.push(' ');}
    else if(c==='@'){line.splice(this.x,0,...Array(one).fill(' '));line.length=this.cols;}
    else if(c==='L'||c==='M'){const {top}=this;this.top=this.y;this.#scroll(c==='L'?-one:one);this.top=top;}
    else if(c==='S')this.#scroll(one);else if(c==='T')this.#scroll(-one);
    else if(c==='r'){this.top=one-1;this.bottom=Math.min(this.rows,n[1]??this.rows)-1;this.x=0;this.y=0;}
    else if(c==='s')this.saved=[this.x,this.y];else if(c==='u')[this.x,this.y]=this.saved??[0,0];
    else if(c==='n'){clamp();return a===6?`\x1b[${this.y+1};${this.x+1}R`:a===5?'\x1b[0n':'';}
    else if(c==='c')return '\x1b[?1;2c';
    clamp();
  }
}
