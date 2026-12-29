// Native drills exercise the exact guard included by ATC_Executor.mq5.
#include <cassert>
#include <iostream>
#include <limits>
#include <string>
using std::string;
#include "../Include/ATC/Executor/ShadowGuard.mqh"
#include "../Include/ATC/Executor/ShadowLifecycleDrills.mqh"
int main() {
  const ShadowInput good{true,true,true,true,true,true,true,1000,5000,15,50,false};
  auto s=good;
  assert(ShadowLocalGate(s)==SHADOW_LOCAL_OK);
  assert(ShadowDecision(s)==SHADOW_RESEARCH_OPEN);
  s=good; s.enabled=false; assert(ShadowDecision(s)==SHADOW_DISABLED);
  s=good; s.demo=false; assert(ShadowDecision(s)==SHADOW_NOT_DEMO);
  s=good; s.binding=false; assert(ShadowDecision(s)==SHADOW_BINDING_MISMATCH);
  s=good; s.connected=false; assert(ShadowDecision(s)==SHADOW_DISCONNECTED);
  s=good; s.clockVerified=false; assert(ShadowDecision(s)==SHADOW_CLOCK_UNVERIFIED);
  s=good; s.quoteValid=false; assert(ShadowDecision(s)==SHADOW_QUOTE_INVALID);
  s=good; s.spreadTicks=std::numeric_limits<double>::quiet_NaN(); assert(ShadowDecision(s)==SHADOW_QUOTE_INVALID);
  s=good; s.ageMs=5001; assert(ShadowDecision(s)==SHADOW_QUOTE_STALE);
  s=good; s.ageMs=-1001; assert(ShadowDecision(s)==SHADOW_QUOTE_STALE);
  s=good; s.spreadTicks=51; assert(ShadowDecision(s)==SHADOW_SPREAD_LIMIT);
  s=good; s.exposurePresent=true; assert(ShadowDecision(s)==SHADOW_EXPOSURE_PRESENT);
  s=good; s.historyAdjacent=false; assert(ShadowDecision(s)==SHADOW_HISTORY_GAP);
  s=good; s.ageMs=5000; s.spreadTicks=50; assert(ShadowDecision(s)==SHADOW_RESEARCH_OPEN);
  s=good; assert(!ShadowEmergency(s));
  s.connected=false; assert(ShadowEmergency(s)); assert(ShadowEmergencyReason(s)=="terminal disconnected");
  s=good; s.clockVerified=false; assert(ShadowEmergency(s));
  s=good; s.exposurePresent=true; assert(ShadowEmergency(s));
  s=good; s.binding=false; assert(ShadowEmergency(s));
  s=good; s.quoteValid=false; assert(!ShadowEmergency(s)); // candidate blocked but not a terminal emergency
  assert(ShadowRestartAllowed(false,false,false));
  assert(!ShadowRestartAllowed(true,false,false));
  assert(!ShadowRestartAllowed(false,true,false));
  assert(!ShadowRestartAllowed(false,false,true));
  assert(!ShadowRestartAllowed(true,true,false));
  assert(LifeDrills()==18);
  std::cout << "14 shadow safety and 18 synthetic lifecycle drills passed; no execution path\n";
}
