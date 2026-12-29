#property strict
#property script_show_inputs
#property description "ATC qualification evidence: demo read-only native calculations and synthetic drills"
#include <ATC/Executor/ShadowLifecycleDrills.mqh>
input bool ConfirmReadOnlyDemo=false;
input string ExpectedSymbol="XAUUSD";
input int ExpectedOffsetMinutes=999;

bool Pos(double v){return MathIsValidNumber(v)&&v>0;}
bool OnGrid(double v,double step)
{
   if(!Pos(v)||!Pos(step)) return false;
   return MathAbs(v/step-MathRound(v/step))<0.000001;
}
void OnStart()
{
   if(!ConfirmReadOnlyDemo||MQLInfoInteger(MQL_TESTER)||AccountInfoInteger(ACCOUNT_TRADE_MODE)!=ACCOUNT_TRADE_MODE_DEMO||
      !TerminalInfoInteger(TERMINAL_CONNECTED)||_Symbol!=ExpectedSymbol||
      ExpectedOffsetMinutes< -720||ExpectedOffsetMinutes>840||ExpectedOffsetMinutes%5!=0)
   {Print("ATC qualification refused: explicit demo, symbol and current offset required");return;}
   long login=AccountInfoInteger(ACCOUNT_LOGIN);
   string server=AccountInfoString(ACCOUNT_SERVER);
   long checked=(long)TimeGMT();
   MqlTick q;
   if(!SymbolInfoTick(_Symbol,q)||q.time_msc<=0||!Pos(q.bid)||!Pos(q.ask)||q.ask<q.bid)
   {Print("ATC qualification refused: quote unavailable");return;}
   long age=checked*1000-(q.time_msc-(long)ExpectedOffsetMinutes*60000);
   if(age< -999||age>5000) {Print("ATC qualification refused: current clock or quote age");return;}
   int positions=PositionsTotal(),orders=OrdersTotal();
   double reserved=AccountInfoDouble(ACCOUNT_MARGIN),free=AccountInfoDouble(ACCOUNT_MARGIN_FREE);
   if(!MathIsValidNumber(reserved)||reserved<0||!MathIsValidNumber(free)) return;
   int drills=LifeDrills();
   bool profitAvailable=false,profitMatches=false,marginAvailable=false,marginWithinFree=false;
   if(positions==0&&orders==0&&reserved==0&&free>0)
   {
      double tick=SymbolInfoDouble(_Symbol,SYMBOL_TRADE_TICK_SIZE);
      double point=SymbolInfoDouble(_Symbol,SYMBOL_POINT);
      double lossTick=SymbolInfoDouble(_Symbol,SYMBOL_TRADE_TICK_VALUE_LOSS);
      double volume=SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_MIN);
      double step=SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_STEP);
      double max=SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_MAX);
      long stops=SymbolInfoInteger(_Symbol,SYMBOL_TRADE_STOPS_LEVEL);
      long freeze=SymbolInfoInteger(_Symbol,SYMBOL_TRADE_FREEZE_LEVEL);
      if(Pos(tick)&&Pos(point)&&Pos(lossTick)&&OnGrid(tick,point)&&OnGrid(q.bid,tick)&&OnGrid(q.ask,tick)&&
         OnGrid(volume,step)&&Pos(max)&&volume<=max&&stops>=0&&freeze>=0&&
         (q.ask-q.bid)/tick<=50.000001)
      {
         double distance=MathMax(100.0,MathCeil(MathMax(stops,freeze)*point/tick)+1)*tick;
         double stop=NormalizeDouble(q.bid-distance,_Digits),profit=0,margin=0;
         if(OnGrid(stop,tick)&&stop<q.bid)
         {
            double model=(q.ask-stop)/tick*lossTick*volume;
            profitAvailable=Pos(model)&&OrderCalcProfit(ORDER_TYPE_BUY,_Symbol,volume,q.ask,stop,profit)&&MathIsValidNumber(profit)&&profit<0;
            // Engineering parity tolerance only; excludes fees and slippage.
            profitMatches=profitAvailable&&MathAbs(-profit-model)<=MathMax(0.01,model*0.001);
            marginAvailable=OrderCalcMargin(ORDER_TYPE_BUY,_Symbol,volume,q.ask,margin)&&MathIsValidNumber(margin)&&margin>=0;
            marginWithinFree=marginAvailable&&margin<=free;
         }
      }
   }
   if(AccountInfoInteger(ACCOUNT_TRADE_MODE)!=ACCOUNT_TRADE_MODE_DEMO||AccountInfoInteger(ACCOUNT_LOGIN)!=login||
      AccountInfoString(ACCOUNT_SERVER)!=server||!TerminalInfoInteger(TERMINAL_CONNECTED)||
      PositionsTotal()!=positions||OrdersTotal()!=orders||AccountInfoDouble(ACCOUNT_MARGIN)!=reserved)
   {Print("ATC qualification refused: account snapshot changed");return;}
   string file="ATC-Qualification-Broker-"+IntegerToString(checked)+".csv";
   if(FileIsExist(file)) {Print("ATC qualification refuses to overwrite evidence");return;}
   int h=FileOpen(file,FILE_WRITE|FILE_CSV|FILE_ANSI,',');
   if(h==INVALID_HANDLE) {Print("ATC qualification evidence write failed");return;}
   bool ok=FileWrite(h,"schema","utc_seconds","positions","pending_orders","reserved_margin","profit_available","profit_matches","margin_available","margin_within_free","synthetic_drills")==0?false:true;
   if(ok) ok=FileWrite(h,"ATC-BROKER-REFERENCE/1",checked,positions,orders,(int)(reserved>0),(int)profitAvailable,(int)profitMatches,(int)marginAvailable,(int)marginWithinFree,drills)>0;
   FileFlush(h);FileClose(h);
   Print("ATC qualification ",ok?"evidence saved":"write failed","; synthetic drills ",drills,"/18; no orders; no cost, history or execution verification");
}
