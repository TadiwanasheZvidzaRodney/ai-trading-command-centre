// Run the same pure protocol code with a minimal MQL string adapter.
#include <cassert>
#include <string>
using std::string;
int StringLen(string s) { return (int)s.size(); }
int StringFind(string s,string sub) { return s.find(sub)==string::npos ? -1 : (int)s.find(sub); }
string StringSubstr(string s,int pos,int len=-1) { return pos>=StringLen(s)?"":s.substr(pos,len); }
string IntegerToString(long value) { return std::to_string(value); }
#include "../Include/ATC/Observer/Delivery.mqh"

long StringToInteger(string value) { return std::stol(value); }
#include "../Include/ATC/Observer/History.mqh"

int main() {
  assert(AtcWindowStart(100)==53 && AtcWindowStart(48)==1 && AtcWindowStart(1)==1);
  long rev=-1, stamp=-1;
  string prefix="ATC1 BARS id 1 M5 ";
  assert(AtcBarReceipt(prefix+"0 0",prefix,rev,stamp) && rev==0 && stamp==0);
  assert(AtcBarReceipt(prefix+"5 1760000000",prefix,rev,stamp) && rev==5 && stamp==1760000000);
  assert(!AtcBarReceipt(prefix+"5 bad",prefix,rev,stamp));
  assert(!AtcBarReceipt("ATC1 BARS id 1 H1 1 1760000000",prefix,rev,stamp));
  string id="12345678-1234-4321-8123-123456789abc", token=id+"."+string(43,'a');
  assert(AtcSettings("https://demo.example.com",token));
  for(auto origin:{"http://demo.test","https://bad.test/path","https://good.test@bad.test","https://bad.test\n"})
    assert(!AtcSettings(origin,token));
  assert(!AtcSettings("https://demo.test",token+"\r\n"));
  AtcDelivery d;
  string opened="ATC1 STREAM "+id+" 2", ack="ATC1 ACK "+id+" 2 ";
  d.Start("nonce-0123456789");
  auto boot=d.Next(0,"{}","1a");
  assert(boot=="{\"nonce\":\"nonce-0123456789\"}");
  d.Result(0,-1,"",0,0);
  assert(d.Next(2999,"{}","1a").empty());
  assert(d.Next(3000,"{}","1a")==boot);
  d.Result(3000,200,opened,0,0);
  assert(d.Path()=="/api/v1/mt5/snapshots");
  auto first=d.Next(6000,"{\"version\":1}","1a");
  assert(first=="{\"version\":1,\"streamId\":\""+id+"\",\"generation\":2,\"sequence\":1}");
  assert(AtcHttpResult(1003)==-1 && AtcHttpResult(-1)==-1);
  for(int status:{200,301,400,401,403,409,429,503}) assert(AtcHttpResult(status)==status);
  d.Result(6000,AtcHttpResult(1003),"",0,0);
  assert(d.Next(9000,"{}","1b")==first);
  d.Result(9000,200,ack+"1",0,0);
  assert(d.Next(23000,"{}","1a").empty());
  assert(!d.Next(24000,"{}","1a").empty());
  d.Result(24000,429,"",40,0);
  assert(d.Next(63000,"{}","1b").empty());
  assert(d.Next(64000,"{}","1c").find("\"sequence\":3")!=string::npos);
  d.Result(64000,-1,"",0,0);
  assert(d.Next(71000,"{}","0").find("\"sequence\":4")!=string::npos);
  d.Result(71000,200,ack+"3",0,0);
  assert(d.Next(999999,"{}","1a").empty());
  for(int status:{301,307,400,401,403,413,200}) {
    d.Start("nonce-0123456789");
    d.Result(0,status,"bad",0,0);
    assert(d.Next(999999,"{}","1").empty());
  }
  d.Start("nonce-0123456789");
  d.Result(0,409,"",0,0);
  assert(d.Next(60000,"{}","1").empty());
  assert(d.Next(61000,"{}","1")==boot);
}
