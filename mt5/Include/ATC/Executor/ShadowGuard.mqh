// Pure fail-closed checks shared by the shadow EA and native safety drills.
#ifndef ATC_SHADOW_GUARD
#define ATC_SHADOW_GUARD
enum ShadowGate
{
   SHADOW_LOCAL_OK=0,
   SHADOW_DISABLED,
   SHADOW_NOT_DEMO,
   SHADOW_BINDING_MISMATCH,
   SHADOW_DISCONNECTED,
   SHADOW_CLOCK_UNVERIFIED,
   SHADOW_QUOTE_INVALID,
   SHADOW_QUOTE_STALE,
   SHADOW_SPREAD_LIMIT,
   SHADOW_EXPOSURE_PRESENT,
   SHADOW_HISTORY_GAP,
   SHADOW_RESEARCH_OPEN
};
struct ShadowInput
{
   bool enabled,demo,binding,connected,clockVerified,quoteValid,historyAdjacent;
   long ageMs,maxAgeMs;
   double spreadTicks;
   int spreadLimit;
   bool exposurePresent;
};
ShadowGate ShadowLocalGate(ShadowInput &s)
{
   if(!s.enabled) return SHADOW_DISABLED;
   if(!s.demo) return SHADOW_NOT_DEMO;
   if(!s.binding) return SHADOW_BINDING_MISMATCH;
   if(!s.connected) return SHADOW_DISCONNECTED;
   if(!s.clockVerified) return SHADOW_CLOCK_UNVERIFIED;
   if(!s.quoteValid || !(s.spreadTicks>=0)) return SHADOW_QUOTE_INVALID;
   if(s.maxAgeMs<1 || s.ageMs< -1000 || s.ageMs>s.maxAgeMs) return SHADOW_QUOTE_STALE;
   if(s.spreadLimit<1 || s.spreadTicks>s.spreadLimit+0.000001) return SHADOW_SPREAD_LIMIT;
   if(s.exposurePresent) return SHADOW_EXPOSURE_PRESENT;
   if(!s.historyAdjacent) return SHADOW_HISTORY_GAP;
   return SHADOW_LOCAL_OK;
}
// Neither a fresh session tag nor a restart can clear a local safety lock.
bool ShadowRestartAllowed(bool fileLocked,bool terminalLocked,bool operatorLock)
{
   return !fileLocked && !terminalLocked && !operatorLock;
}
// A terminal emergency requires operator review and a fresh session tag.
bool ShadowEmergency(ShadowInput &s)
{
   return !s.enabled || !s.demo || !s.binding || !s.connected || !s.clockVerified || s.exposurePresent;
}
string ShadowEmergencyReason(ShadowInput &s)
{
   if(!s.enabled) return "shadow disabled";
   if(!s.demo || !s.binding) return "demo/account binding changed";
   if(!s.connected) return "terminal disconnected";
   if(!s.clockVerified) return "clock unverified";
   if(s.exposurePresent) return "existing account exposure";
   return "unknown emergency";
}
// Deliberately no approval override, order request, or execution branch.
ShadowGate ShadowDecision(ShadowInput &s)
{
   ShadowGate local=ShadowLocalGate(s);
   return local==SHADOW_LOCAL_OK ? SHADOW_RESEARCH_OPEN : local;
}
string ShadowReason(ShadowGate gate)
{
   switch(gate)
   {
      case SHADOW_LOCAL_OK: return "local checks passed";
      case SHADOW_DISABLED: return "shadow disabled";
      case SHADOW_NOT_DEMO: return "not demo";
      case SHADOW_BINDING_MISMATCH: return "account binding mismatch";
      case SHADOW_DISCONNECTED: return "terminal disconnected";
      case SHADOW_CLOCK_UNVERIFIED: return "clock unverified";
      case SHADOW_QUOTE_INVALID: return "quote invalid";
      case SHADOW_QUOTE_STALE: return "quote stale";
      case SHADOW_SPREAD_LIMIT: return "spread limit";
      case SHADOW_EXPOSURE_PRESENT: return "existing account exposure";
      case SHADOW_HISTORY_GAP: return "history gap";
      case SHADOW_RESEARCH_OPEN: return "research qualification unresolved";
   }
   return "unknown gate";
}
#endif
