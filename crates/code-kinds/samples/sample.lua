#!/usr/bin/env lua
-- A queue.
local Queue = {}
Queue.__index = Queue
local MAX_ITEMS <const> = 10

--[[ A block
     comment. ]]
function Queue.new(size)
  return setmetatable({ size = size or 0x10, items = {} }, Queue)
end

function Queue:push(item)
  if #self.items >= MAX_ITEMS and item ~= nil then
    error("full: " .. tostring(self.size))
  elseif not item then
    goto done
  end
  self.items[#self.items + 1] = item
  ::done::
end

local function each(queue, visit, ...)
  for i, item in ipairs(queue.items) do visit(item, i, ...) end
  while true do break end
end

local text = [[
  function not_code() end
]]

Queue.pop = function(self)
  return table.remove(self.items, 1.5)
end

describe("Queue", function()
  it("pops what was pushed", function()
    assert(Queue.new(1):pop() == nil)
  end)
end)
