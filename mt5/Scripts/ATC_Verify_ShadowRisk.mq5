#property strict
#property script_show_inputs
#property description "ATC shadow risk reference: demo, hypothetical broker calculations only"
input long ExpectedDemoLogin=0;
input string ExpectedServer="";
input string ExpectedSymbol="XAUUSD";
input int BrokerUtcOffsetMinutes=999;
input datetime OffsetValidFromUtc=0;
input datetime OffsetValidUntilUtc=0;
input double RiskPct=0;
input double StopPrice=0;
input double RoundTripCostsPerLot=-1;
input int AdverseSlippageTicks=-1;
bool Positive(double v){return MathIsValidNumber(v)&&v>0;}
bool Grid(double value,double step)
{
   if(!Positive(step)||!Positive(value)) return false;
   double units=value/step;
   return MathIsValidNumber(units)&&MathAbs(units-MathRound(units))<0.000001;
}
void Reject(string why){Print("ATC Shadow Risk: blocked | ",why," | no orders");}
void OnStart()
{
   if(MQLInfoInteger(MQL_TESTER)||AccountInfoInteger(ACCOUNT_TRADE_MODE)!=ACCOUNT_TRADE_MODE_DEMO||
      ExpectedDemoLogin<=0||AccountInfoInteger(ACCOUNT_LOGIN)!=ExpectedDemoLogin||
      StringLen(ExpectedServer)==0||AccountInfoString(ACCOUNT_SERVER)!=ExpectedServer||
      _Symbol!=ExpectedSymbol||!TerminalInfoInteger(TERMINAL_CONNECTED)||
      BrokerUtcOffsetMinutes<-840||BrokerUtcOffsetMinutes>840||OffsetValidFromUtc<=0||
      OffsetValidUntilUtc<=OffsetValidFromUtc||TimeGMT()<OffsetValidFromUtc||TimeGMT()>=OffsetValidUntilUtc)
   {Reject("demo, symbol, connection or clock binding unavailable");return;}
   if(!Positive(RiskPct)||RiskPct>1||!Positive(StopPrice)||!MathIsValidNumber(RoundTripCostsPerLot)||
      RoundTripCostsPerLot<0||AdverseSlippageTicks<0||AdverseSlippageTicks>10000)
   {Reject("explicit research assumptions required");return;}
   MqlTick q;
   if(!SymbolInfoTick(_Symbol,q)||!Positive(q.bid)||!Positive(q.ask)||q.ask<q.bid||q.time_msc<=0)
   {Reject("invalid quote");return;}
   long age=(long)TimeGMT()*1000-(q.time_msc-(long)BrokerUtcOffsetMinutes*60000);
   if(age< -999||age>15000){Reject("stale or future quote");return;}
   double tick=SymbolInfoDouble(_Symbol,SYMBOL_TRADE_TICK_SIZE),point=SymbolInfoDouble(_Symbol,SYMBOL_POINT);
   double lossTick=SymbolInfoDouble(_Symbol,SYMBOL_TRADE_TICK_VALUE_LOSS);
   double min=SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_MIN),max=SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_MAX);
   double step=SymbolInfoDouble(_Symbol,SYMBOL_VOLUME_STEP);
   if(!Positive(tick)||!Positive(point)||!Positive(lossTick)||!Grid(tick,point)||
      !Grid(q.bid,tick)||!Grid(q.ask,tick)||!Grid(min,step)||!Grid(max,step)||min>max)
   {Reject("broker specification invalid");return;}
   if((q.ask-q.bid)/tick>50.000001){Reject("spread limit");return;}
   long stops=SymbolInfoInteger(_Symbol,SYMBOL_TRADE_STOPS_LEVEL),freeze=SymbolInfoInteger(_Symbol,SYMBOL_TRADE_FREEZE_LEVEL);
   if(stops<0||freeze<0||!Grid(StopPrice,tick)||StopPrice>=q.bid||
      q.bid-StopPrice+tick*0.0000001<point*MathMax(stops,freeze))
   {Reject("stop grid or distance");return;}
   double balance=AccountInfoDouble(ACCOUNT_BALANCE),equity=AccountInfoDouble(ACCOUNT_EQUITY);
   double free=AccountInfoDouble(ACCOUNT_MARGIN_FREE),margin=AccountInfoDouble(ACCOUNT_MARGIN);
   if(!Positive(balance)||!Positive(equity)||!Positive(free)||!MathIsValidNumber(margin)||margin!=0||
      PositionsTotal()!=0||OrdersTotal()!=0)
   {Reject("account or exposure");return;}
   double budget=MathMin(balance,equity)*RiskPct/100.0;
   // Combined adverse slippage is modeled at entry, also for the margin estimate.
   double adverse=q.ask+AdverseSlippageTicks*tick;
   double brokerProfit=0;
   if(!OrderCalcProfit(ORDER_TYPE_BUY,_Symbol,min,adverse,StopPrice,brokerProfit)||
      !MathIsValidNumber(brokerProfit)||brokerProfit>=0)
   {Reject("broker P/L estimate unavailable");return;}
   double modelPerLot=(q.ask-StopPrice)/tick*lossTick+AdverseSlippageTicks*lossTick+RoundTripCostsPerLot;
   double brokerPerLot=-brokerProfit/min+RoundTripCostsPerLot;
   double perLot=MathMax(modelPerLot,brokerPerLot);
   if(!Positive(perLot)||!Positive(budget)||min*perLot>budget){Reject("minimum lot exceeds loss budget");return;}
   double volume=NormalizeDouble(MathMin(max,MathFloor(budget/(perLot*step))*step),8);
   if(!Grid(volume,step)||volume<min||volume>max||volume*perLot>budget)
   {Reject("cannot verify rounded volume");return;}
   double actualLoss=0,requiredMargin=0;
   if(!OrderCalcProfit(ORDER_TYPE_BUY,_Symbol,volume,adverse,StopPrice,actualLoss)||
      !MathIsValidNumber(actualLoss)||actualLoss>=0||
      MathMax(-actualLoss+RoundTripCostsPerLot*volume,volume*modelPerLot)>budget||
      !OrderCalcMargin(ORDER_TYPE_BUY,_Symbol,volume,adverse,requiredMargin)||
      !MathIsValidNumber(requiredMargin)||requiredMargin<0||requiredMargin>free||
      PositionsTotal()!=0||OrdersTotal()!=0||AccountInfoDouble(ACCOUNT_MARGIN)!=0||
      AccountInfoInteger(ACCOUNT_TRADE_MODE)!=ACCOUNT_TRADE_MODE_DEMO||
      AccountInfoInteger(ACCOUNT_LOGIN)!=ExpectedDemoLogin||AccountInfoString(ACCOUNT_SERVER)!=ExpectedServer)
   {Reject("profit, margin or account recheck failed");return;}
   Print("ATC Shadow Risk reference | hypothetical lots=",DoubleToString(volume,8),
      " | budget=",DoubleToString(budget,8)," | tick-modeled loss=",DoubleToString(volume*modelPerLot,8),
      " | broker-modeled loss+cost=",DoubleToString(-actualLoss+RoundTripCostsPerLot*volume,8),
      " | approximate margin=",DoubleToString(requiredMargin,8)," | currency=",AccountInfoString(ACCOUNT_CURRENCY),
      " | costs supplied, no execution or qualification");
}
