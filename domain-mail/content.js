'use strict';
// Require a data URI prefix; stop at text/attribute/CSS URL boundaries.
const dataUri = /\bdata:(?=[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+[;,]|;base64,|,)[^\s"'<>)]*/gi;
// Decode once for detection while preserving the exact source spans for deletion.
function scanDataUris(value) {
    const named = { amp:'&', colon:':', sol:'/', semi:';', comma:',', quot:'"', apos:"'", lt:'<', gt:'>', nbsp:' ', Tab:'\t', NewLine:'\n' };
    const chars=[], starts=[], ends=[];
    for (let i=0; i<value.length;) {
        const start=i;
        let decoded=null, end=i+1;
        if (value[i]==='&' && value[i+1]==='#') {
            let j=i+2, base=10, n=0, overflow=false;
            if (value[j]==='x' || value[j]==='X') { base=16; j++; }
            const digits=j;
            while (j<value.length) {
                const c=value.charCodeAt(j);
                const d=c>=48 && c<=57 ? c-48 : base===16 && c>=65 && c<=70 ? c-55 : base===16 && c>=97 && c<=102 ? c-87 : -1;
                if (d<0 || d>=base) break;
                if (!overflow) { n=n*base+d; if (n>0x10ffff) overflow=true; }
                j++;
            }
            if (j>digits) {
                end=j+(value[j]===';' ? 1 : 0);
                if (!overflow && n>0 && !(n>=0xd800 && n<=0xdfff)) decoded=String.fromCodePoint(n);
            }
        } else if (value[i]==='&') {
            // Entity names have bounded length; never rescan an unbounded suffix.
            for (const name of Object.keys(named)) {
                if (value.startsWith(name+';',i+1)) { decoded=named[name]; end=i+name.length+2; break; }
            }
        }
        const chunk=decoded===null ? value.slice(start,end) : decoded;
        for (let k=0;k<chunk.length;k++) {
            const sourceEnd=decoded===null ? start+k+1 : end;
            // URL parsing ignores ASCII Tab/LF/CR anywhere, including in payloads.
            // Keep their source spans so deleting a match also removes these bytes.
            if (chunk[k]==='\t' || chunk[k]==='\n' || chunk[k]==='\r') {
                if (ends.length) ends[ends.length-1]=sourceEnd;
                continue;
            }
            chars.push(chunk[k]); starts.push(decoded===null ? start+k : start); ends.push(sourceEnd);
        }
        i=end;
    }
    const view=chars.join(''), ranges=[];
    dataUri.lastIndex=0;
    let match;
    while ((match=dataUri.exec(view))) ranges.push([starts[match.index],ends[dataUri.lastIndex-1]]);
    return ranges;
}
function safeHtml(value) {
    const pieces=[];
    let cursor=0;
    for (const [start,end] of scanDataUris(value)) { pieces.push(value.slice(cursor,start)); cursor=end; }
    pieces.push(value.slice(cursor));
    return pieces.join('');
}
function hasDataUri(value) { return scanDataUris(value).length>0; }

module.exports={safeHtml,hasDataUri};
