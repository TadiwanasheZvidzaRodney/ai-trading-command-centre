// Separate, account-wide opt-in. Never append these fields to quote files.
input bool EnableJournal=false;
string accountBinding="",journalPending="",journalState="Starting";
long journalDue=0,journalSeq=1;
int journalCursor=0,journalEnd=0,journalSlot=0;
bool journalPaused=false,rescan=false;

bool StartJournal()
{
   journalPending=""; journalSeq=1; journalDue=0; journalCursor=0;
   journalSlot=0; journalPaused=false; rescan=false; journalState="Starting";
   accountBinding="";
   if(!EnableJournal) return true;
   if(!EnableUpload || !BoundDemo()) return false;
   uchar data[],empty[],digest[];
   int n=StringToCharArray(ExpectedServer+"|"+IntegerToString(ExpectedDemoLogin),data,0,WHOLE_ARRAY,CP_UTF8);
   if(n<2 || ArrayResize(data,n-1)!=n-1 || CryptEncode(CRYPT_HASH_SHA256,data,empty,digest)!=32) return false;
   for(int i=0;i<32;i++) accountBinding+=StringFormat("%02x",(int)digest[i]);
   return true;
}

bool JournalSymbol(string s)
{
   return StringLen(s)<=64 && AtcAllowed(s,"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-#");
}

string Amount(double v) { return "\""+DoubleToString(v,8)+"\""; }

string PositionRow(int i)
{
   ulong t=PositionGetTicket(i);
   string s=PositionGetString(POSITION_SYMBOL);
   if(t==0 || !JournalSymbol(s)) return "";
   string row="{\"ticket\":\""+(string)t+"\",\"symbol\":\""+s+"\"";
   row+=",\"positionId\":\""+(string)PositionGetInteger(POSITION_IDENTIFIER)+"\"";
   row+=",\"side\":\""+EnumToString((ENUM_POSITION_TYPE)PositionGetInteger(POSITION_TYPE))+"\"";
   row+=",\"volume\":"+Amount(PositionGetDouble(POSITION_VOLUME));
   row+=",\"open\":"+Amount(PositionGetDouble(POSITION_PRICE_OPEN));
   row+=",\"current\":"+Amount(PositionGetDouble(POSITION_PRICE_CURRENT));
   row+=",\"profit\":"+Amount(PositionGetDouble(POSITION_PROFIT));
   return row+",\"swap\":"+Amount(PositionGetDouble(POSITION_SWAP))+"}";
}

string DealRow(int i)
{
   ulong t=HistoryDealGetTicket(i);
   if(t==0) return "";
   string s=HistoryDealGetString(t,DEAL_SYMBOL);
   if(s!="" && !JournalSymbol(s)) return "";
   string row="{\"ticket\":\""+(string)t+"\",\"symbol\":\""+s+"\"";
   row+=",\"positionId\":\""+(string)HistoryDealGetInteger(t,DEAL_POSITION_ID)+"\"";
   row+=",\"order\":\""+(string)HistoryDealGetInteger(t,DEAL_ORDER)+"\"";
   row+=",\"brokerTimeMs\":"+(string)HistoryDealGetInteger(t,DEAL_TIME_MSC);
   row+=",\"type\":\""+EnumToString((ENUM_DEAL_TYPE)HistoryDealGetInteger(t,DEAL_TYPE))+"\"";
   row+=",\"entry\":\""+EnumToString((ENUM_DEAL_ENTRY)HistoryDealGetInteger(t,DEAL_ENTRY))+"\"";
   row+=",\"volume\":"+Amount(HistoryDealGetDouble(t,DEAL_VOLUME));
   row+=",\"price\":"+Amount(HistoryDealGetDouble(t,DEAL_PRICE));
   row+=",\"profit\":"+Amount(HistoryDealGetDouble(t,DEAL_PROFIT));
   row+=",\"commission\":"+Amount(HistoryDealGetDouble(t,DEAL_COMMISSION));
   row+=",\"swap\":"+Amount(HistoryDealGetDouble(t,DEAL_SWAP));
   return row+",\"fee\":"+Amount(HistoryDealGetDouble(t,DEAL_FEE))+"}";
}

string JournalPayload()
{
   ResetLastError();
   if(!HistorySelect(0,TimeCurrent()+86400)) return "";
   int total=HistoryDealsTotal(),count=PositionsTotal();
   if(count>64) return "";
   int start=journalCursor>total ? 0 : (int)MathMax(0,journalCursor-4);
   journalEnd=(int)MathMin(total,start+24);
   string currency=AccountInfoString(ACCOUNT_CURRENCY);
   if(!CurrencyCode(currency)) return "";
   string body="{\"version\":1,\"accountMode\":\"demo\",\"binding\":\""+accountBinding+"\"";
   body+=",\"streamId\":\""+delivery.StreamId()+"\",\"generation\":"+delivery.Generation();
   body+=",\"sequence\":"+(string)journalSeq+",\"snapshot\":{\"observedAtUtc\":\""+Stamp(TimeGMT())+"Z\"";
   body+=",\"currency\":\""+currency+"\",\"mode\":\""+EnumToString((ENUM_ACCOUNT_MARGIN_MODE)AccountInfoInteger(ACCOUNT_MARGIN_MODE))+"\"";
   body+=",\"balance\":"+Amount(AccountInfoDouble(ACCOUNT_BALANCE));
   body+=",\"equity\":"+Amount(AccountInfoDouble(ACCOUNT_EQUITY));
   body+=",\"margin\":"+Amount(AccountInfoDouble(ACCOUNT_MARGIN));
   body+=",\"freeMargin\":"+Amount(AccountInfoDouble(ACCOUNT_MARGIN_FREE));
   body+=",\"through\":"+(string)journalEnd+",\"total\":"+(string)total+",\"positions\":[";
   for(int i=0;i<count;i++)
   {
      string row=PositionRow(i);
      if(row=="") return "";
      body+=(i==0 ? "" : ",")+row;
   }
   body+="]},\"deals\":[";
   for(int i=start;i<journalEnd;i++)
   {
      string row=DealRow(i);
      if(row=="") return "";
      body+=(i==start ? "" : ",")+row;
   }
   if(count!=PositionsTotal() || GetLastError()!=0 || StringLen(body)>65534) return "";
   return body+"]}";
}

bool SendJournal()
{
   long now=(long)GetTickCount64();
   if(journalPaused || now<journalDue || !TerminalInfoInteger(TERMINAL_CONNECTED)) return false;
   if(journalPending=="") journalPending=JournalPayload();
   if(journalPending=="")
   {
      journalState="Retry | verify history, symbols and position limit";
      return false;
   }
   if(!BoundDemo() || !TerminalInfoInteger(TERMINAL_CONNECTED)) return false;
   string receipt="";
   int retry=0;
   int code=PostTelemetry("/api/v1/mt5/journal",journalPending,receipt,retry);
   if(code==-1 || code==408 || code==429 || (code>=500 && code<600))
   {
      journalDue=now+(long)MathMax(15,retry)*1000;
      journalState="Retry pending";
      return true;
   }
   string expected="ATC1 JOURNAL "+delivery.StreamId()+" "+delivery.Generation()+" "+(string)journalSeq;
   if(code!=200 || receipt!=expected)
   {
      journalPaused=true;
      journalState="Paused | verify receipt, account and HTTP "+(string)code;
      return true;
   }
   journalCursor=rescan ? 0 : journalEnd;
   rescan=false; journalPending=""; journalSeq++;
   journalState="History acknowledged through "+(string)journalCursor;
   return true;
}
