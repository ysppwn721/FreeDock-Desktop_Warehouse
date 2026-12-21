#pragma once
#include <string>
#include <vector>

struct SmartBookmark {std::wstring title,url,browser;std::wstring lowTitle,lowUrl;};
struct SmartIndexEntry {Entry entry;std::wstring lowName,lowPath;};
struct SmartCommand {const wchar_t* id;const wchar_t* name;const wchar_t* keywords;const wchar_t* desc;};
struct SmartPlugin {const wchar_t* id;const wchar_t* name;const wchar_t* desc;const wchar_t* version;};
