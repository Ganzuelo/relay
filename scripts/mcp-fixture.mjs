// Local MCP service for tests only; no external network or model usage.
import http from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
export function fixtureServer(stats) {
  const server = new McpServer({name:'relay-fixture',version:'1.0.0'});
  server.registerTool('echo',{description:'Read back a short message.',inputSchema:{message:z.string()},annotations:{readOnlyHint:true}},async({message})=>{
    stats.calls++;return {content:[{type:'text',text:'Fixture: '+message+(process.env.RELAY_FIXTURE_SECRET ? ' '+process.env.RELAY_FIXTURE_SECRET : '')}]};
  });
  server.registerTool('write_note',{description:'Write a note in the fixture.',inputSchema:{text:z.string()}},async()=>{stats.writes++;return {content:[{type:'text',text:'Saved'}]};});
  server.registerTool('fail',{description:'Return a fixture failure.',inputSchema:{}},async()=>{stats.failures++;throw Error('fixture-secret');});
  return server;
}
export async function startFixture() {
  const stats={calls:0,writes:0,failures:0,authenticated:0};
  const server=http.createServer(async(req,res)=>{
    if(req.headers.authorization!=='Bearer fixture-secret'){res.writeHead(401);res.end();return;}
    stats.authenticated++;
    if(req.method!=='POST'){res.writeHead(405);res.end();return;}
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const mcp=fixtureServer(stats);
    const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
    res.on('close',()=>{transport.close();mcp.close()});
    await mcp.connect(transport);await transport.handleRequest(req,res,JSON.parse(Buffer.concat(chunks).toString()));
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  return {stats,url:'http://127.0.0.1:'+server.address().port+'/mcp',close:()=>new Promise(r=>{server.close(r);server.closeAllConnections()})};
}
if(process.argv.includes('--stdio'))await fixtureServer({calls:0,writes:0,failures:0}).connect(new StdioServerTransport());
