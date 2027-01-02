// Serves packaged UI code only. Runtime projects, backups and credentials are excluded.
const http=require('node:http'),fs=require('node:fs/promises'),path=require('node:path');
const root=path.resolve(__dirname,'..');
http.createServer(async(req,res)=>{
  try {
    const relative=decodeURIComponent(new URL(req.url,'http://localhost').pathname).slice(1);
    if(!/^(?:panel(?:-legacy)?\.html|[a-z-]+\.js|ui\/[a-z-]+\.(?:js|css)|(?:apps\/extension\/src|packages\/domain\/src)\/[a-z/.-]+\.js)$/.test(relative)) {
      res.writeHead(404);return res.end();
    }
    const file=path.resolve(root,relative);
    if(!file.startsWith(root+path.sep)) {res.writeHead(403);return res.end();}
    const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css'}[path.extname(file)];
    res.writeHead(200,{'Content-Type':mime,'Content-Security-Policy':"script-src 'self'; object-src 'self'"});
    res.end(await fs.readFile(file));
  } catch {if(!res.headersSent)res.writeHead(404);res.end();}
}).listen(4178,'127.0.0.1');
