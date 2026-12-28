// Native adapter for the exact MQL5 detector. Input: UTC OHLC rows, whitespace-delimited.
#include <iostream>
#include <iomanip>
#include <string>
using std::string;
#include "../Include/ATC/Research/ATC001.mqh"
int main() {
  ResearchScan scan;
  ResearchBar b;
  int n=0;
  std::cout << std::setprecision(17);
  while (std::cin >> b.time >> b.open >> b.high >> b.low >> b.close) {
    if(n==ATC_WINDOW) {
      for(int k=1;k<n;k++) scan.bars[k-1]=scan.bars[k];
      --n;
    }
    scan.bars[n++]=b;
    scan.Scan(n);
    if(scan.overflow) return 2;
    for(int k=0;k<scan.count;k++) {
      auto e=scan.events[k];
      std::cout << e.time << ',' << e.kind << ',' << e.reason << ',' << e.left << ','
                << e.right << ',' << e.confirmed << ',' << e.origin << ',' << e.context
                << ',' << e.rim << ',' << e.floor << ',' << e.depth << ',' << e.band << '\n';
    }
  }
  return std::cin.eof()?0:1;
}
