#pragma once
#include <string>
#include <vector>
#include <cstdint>

struct RecentFileInfo {std::wstring name,path;};
struct RecentCacheEntry {std::vector<RecentFileInfo> files;uint64_t at=0;};
