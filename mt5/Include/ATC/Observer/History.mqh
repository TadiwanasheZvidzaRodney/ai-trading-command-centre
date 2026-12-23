// Window positions are counted from the forming candle at index zero.
// Always overlap two closed bars after recovery. Never read index zero.
int AtcWindowStart(int oldest)
{
   return oldest>48 ? oldest-47 : 1;
}

bool AtcBarReceipt(string body,string prefix,long &revision,long &acceptedThrough)
{
   if(StringFind(body,prefix)!=0) return false;
   string fields=StringSubstr(body,StringLen(prefix));
   int pos=StringFind(fields," ");
   if(pos<1 || pos>15 || pos+1>=StringLen(fields)) return false;
   string left=StringSubstr(fields,0,pos);
   string right=StringSubstr(fields,pos+1);
   if(StringLen(right)>10 || !AtcAllowed(left,"0123456789") ||
      !AtcAllowed(right,"0123456789")) return false;
   long rev=StringToInteger(left),stamp=StringToInteger(right);
   if((rev==0)!=(stamp==0)) return false;
   revision=rev;
   acceptedThrough=stamp;
   return true;
}
