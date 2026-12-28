#property strict
#property version "1.00"
#property description "ATC research archive: tester-only bounded tick exports, no orders"
#include <ATC/Research/ATC001.mqh>

input string ExpectedSymbol="XAUUSD";
input int BrokerUtcOffsetMinutes=999;
input datetime ArchiveFrom=0;
input datetime ArchiveUntil=0;
input int ChunkDays=10;
input int MaxTicksPerChunk=5000000;
input string BatchTag="";

ResearchScan scanner;
int barCount=0,barFile=INVALID_HANDLE,eventFile=INVALID_HANDLE,tickFile=INVALID_HANDLE,runFile=INVALID_HANDLE;
long totalTicks=0,totalBars=0,totalEvents=0;
datetime chunkFrom=0,chunkUntil=0,seen=0;
bool failed=false;
string batch;

bool ValidTag(string s)
{
   if(StringLen(s)<1 || StringLen(s)>48) return false;
   for(int i=0;i<StringLen(s);i++)
   {
      ushort c=StringGetCharacter(s,i);
      if(!((c>=48 && c<=57)||(c>=65 && c<=90)||(c>=97 && c<=122)||c==45||c==95)) return false;
   }
   return true;
}
void Fail(string message)
{
   failed=true;
   Print("ATC Archive stopped: ",message);
   ExpertRemove();
}
void CloseChunk(int reason)
{
   if(tickFile!=INVALID_HANDLE) { FileClose(tickFile); tickFile=INVALID_HANDLE; }
   if(barFile!=INVALID_HANDLE) { FileClose(barFile); barFile=INVALID_HANDLE; }
   if(eventFile!=INVALID_HANDLE) { FileClose(eventFile); eventFile=INVALID_HANDLE; }
   if(runFile!=INVALID_HANDLE)
   {
      FileWrite(runFile,"ATC-RESEARCH/1.1",_Symbol,BrokerUtcOffsetMinutes,(long)chunkFrom,(long)chunkUntil,
          DoubleToString(SymbolInfoDouble(_Symbol,SYMBOL_TRADE_TICK_SIZE),_Digits),totalTicks,totalBars,totalEvents,
          failed?1:0,reason,1,TerminalInfoInteger(TERMINAL_BUILD));
      FileClose(runFile); runFile=INVALID_HANDLE;
   }
}
bool OpenChunk(datetime start)
{
   chunkFrom=start; chunkUntil=(datetime)MathMin((long)ArchiveUntil,(long)start+ChunkDays*86400);
   string p=batch+"\\chunk-"+IntegerToString((long)chunkFrom)+"\\ATC-Research-";
   if(FileIsExist(p+"bars.csv") || FileIsExist(p+"events.csv") || FileIsExist(p+"ticks.csv") || FileIsExist(p+"run.csv"))
   { Fail("refusing to overwrite existing chunk"); return false; }
   barCount=0; seen=0; totalTicks=0; totalBars=0; totalEvents=0;
   runFile=FileOpen(p+"run.csv",FILE_WRITE|FILE_CSV|FILE_ANSI,',');
   barFile=FileOpen(p+"bars.csv",FILE_WRITE|FILE_CSV|FILE_ANSI,',');
   eventFile=FileOpen(p+"events.csv",FILE_WRITE|FILE_CSV|FILE_ANSI,',');
   tickFile=FileOpen(p+"ticks.csv",FILE_WRITE|FILE_CSV|FILE_ANSI,',');
   if(runFile==INVALID_HANDLE || barFile==INVALID_HANDLE || eventFile==INVALID_HANDLE || tickFile==INVALID_HANDLE ||
      FileWrite(runFile,"version","symbol","offset_minutes","offset_from","offset_until","tick_size","ticks","bars","events","failed","reason","export_ticks","terminal_build")==0 ||
      FileWrite(barFile,"time","open","high","low","close","tick_time_msc","bid","ask","adjacent")==0 ||
      FileWrite(eventFile,"time","kind","reason","left","right","confirmed","origin","context","rim","floor","depth","band")==0 ||
      FileWrite(tickFile,"time_msc","bid","ask")==0)
   { Fail("chunk open/header failed"); return false; }
   Print("ATC Archive chunk ",chunkFrom," to ",chunkUntil);
   return true;
}
int OnInit()
{
   if(!MQLInfoInteger(MQL_TESTER)||MQLInfoInteger(MQL_OPTIMIZATION)||_Period!=PERIOD_M5||_Symbol!=ExpectedSymbol||
      SymbolInfoInteger(_Symbol,SYMBOL_CHART_MODE)!=SYMBOL_CHART_MODE_BID||
      BrokerUtcOffsetMinutes < -840 || BrokerUtcOffsetMinutes > 840 || ArchiveFrom<=0 ||
      ArchiveUntil<=ArchiveFrom || (long)ArchiveUntil-ArchiveFrom>180*86400 ||
      (long)ArchiveFrom%86400!=0 || (long)ArchiveUntil%86400!=0 ||
      ChunkDays<5 || ChunkDays>20 || MaxTicksPerChunk<1 || MaxTicksPerChunk>10000000 || !ValidTag(BatchTag))
   { Print("ATC Archive requires a single bid-chart M5 tester run and bounded broker dates, offset and unique tag"); return INIT_PARAMETERS_INCORRECT; }
   batch="ATC-Archive-"+BatchTag;
   Print("ATC Archive research only; supplied offset is not independently verified; no orders");
   return INIT_SUCCEEDED;
}
void OnTick()
{
   if(failed) return;
   MqlTick tick;
   if(!SymbolInfoTick(_Symbol,tick)) { Fail("tick unavailable"); return; }
   if(tick.time_msc<(long)ArchiveFrom*1000 || tick.time_msc>=(long)ArchiveUntil*1000) return;
   datetime start=ArchiveFrom+(datetime)(((tick.time_msc/1000-(long)ArchiveFrom)/(ChunkDays*86400))*(ChunkDays*86400));
   if(start!=chunkFrom)
   {
      if(chunkFrom!=0) CloseChunk(1);
      if(!OpenChunk(start)) return;
   }
   if(totalTicks>=MaxTicksPerChunk || tick.bid<=0 || tick.ask<tick.bid ||
      FileWrite(tickFile,tick.time_msc-(long)BrokerUtcOffsetMinutes*60000,DoubleToString(tick.bid,_Digits),DoubleToString(tick.ask,_Digits))==0)
   { Fail("invalid tick or chunk tick cap reached"); return; }
   totalTicks++;
   datetime current=iTime(_Symbol,PERIOD_M5,0);
   if(current==0 || current==seen) return;
   MqlRates closed[1];
   if(CopyRates(_Symbol,PERIOD_M5,1,1,closed)!=1) return;
   seen=current;
   if(closed[0].time<chunkFrom || closed[0].time+300>chunkUntil || current>=chunkUntil) return;
   if(barCount==ATC_WINDOW) { for(int k=1;k<barCount;k++) scanner.bars[k-1]=scanner.bars[k]; barCount--; }
   ResearchBar b;
   b.time=(long)closed[0].time-BrokerUtcOffsetMinutes*60;
   b.open=closed[0].open; b.high=closed[0].high; b.low=closed[0].low; b.close=closed[0].close;
   if(barCount>0 && b.time<=scanner.bars[barCount-1].time) { Fail("non-monotone closed bars"); return; }
   scanner.bars[barCount]=b; barCount++;
   scanner.Scan(barCount);
   if(scanner.overflow) { Fail("detector capacity exceeded"); return; }
   if(FileWrite(barFile,b.time,DoubleToString(b.open,_Digits),DoubleToString(b.high,_Digits),DoubleToString(b.low,_Digits),DoubleToString(b.close,_Digits),
      tick.time_msc-(long)BrokerUtcOffsetMinutes*60000,DoubleToString(tick.bid,_Digits),DoubleToString(tick.ask,_Digits),current==closed[0].time+300?1:0)==0)
   { Fail("bar export failed"); return; }
   totalBars++;
   for(int k=0;k<scanner.count;k++)
   {
      ResearchEvent e=scanner.events[k];
      if(FileWrite(eventFile,e.time,e.kind,e.reason,e.left,e.right,e.confirmed,e.origin,e.context,DoubleToString(e.rim,16),
         DoubleToString(e.floor,16),DoubleToString(e.depth,16),e.band)==0)
      { Fail("event export failed"); return; }
      totalEvents++;
   }
   FileFlush(barFile); FileFlush(eventFile); FileFlush(tickFile);
}
void OnDeinit(const int reason)
{
   CloseChunk(reason);
   Print("ATC Archive ended; reason ",reason,"; failed=",failed,"; no orders");
}
