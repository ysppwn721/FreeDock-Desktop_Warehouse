#pragma once
#include <string>
#include <vector>

struct LocalScriptInfo {
    std::wstring id,title,description,prefix,runtime,script,exe;
    std::vector<std::wstring> args;
    bool queryPlaceholder=false;
};
