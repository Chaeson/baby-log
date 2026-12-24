import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";

const tableName = process.env.TABLE_NAME;

function requireTableName() {
  if (!tableName) throw new Error("TABLE_NAME is required");
  return tableName;
}

export class DynamoStore {
  constructor(client = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
    marshallOptions: { removeUndefinedValues: true },
  })) {
    this.client = client;
  }

  async get(pk, sk) {
    const result = await this.client.send(new GetCommand({
      TableName: requireTableName(),
      Key: { pk, sk },
      ConsistentRead: true,
    }));
    return result.Item ?? null;
  }

  async put(item, conditionExpression, expressionAttributeNames, expressionAttributeValues) {
    await this.client.send(new PutCommand({
      TableName: requireTableName(),
      Item: item,
      ConditionExpression: conditionExpression,
      ExpressionAttributeNames: expressionAttributeNames,
      ExpressionAttributeValues: expressionAttributeValues,
    }));
    return item;
  }

  async update(key, updateExpression, values, names, conditionExpression) {
    const result = await this.client.send(new UpdateCommand({
      TableName: requireTableName(),
      Key: key,
      UpdateExpression: updateExpression,
      ExpressionAttributeValues: values,
      ExpressionAttributeNames: names,
      ConditionExpression: conditionExpression,
      ReturnValues: "ALL_NEW",
    }));
    return result.Attributes;
  }

  async delete(pk, sk) {
    await this.client.send(new DeleteCommand({ TableName: requireTableName(), Key: { pk, sk } }));
  }

  async query(pk, { prefix, from, to, scanForward = true, consistent = false } = {}) {
    const items = [];
    let exclusiveStartKey;
    do {
      const values = { ":pk": pk };
      let keyConditionExpression = "pk = :pk";
      if (prefix) {
        keyConditionExpression += " AND begins_with(sk, :prefix)";
        values[":prefix"] = prefix;
      } else if (from !== undefined && to !== undefined) {
        keyConditionExpression += " AND sk BETWEEN :from AND :to";
        values[":from"] = from;
        values[":to"] = to;
      }
      const result = await this.client.send(new QueryCommand({
        TableName: requireTableName(),
        KeyConditionExpression: keyConditionExpression,
        ExpressionAttributeValues: values,
        ScanIndexForward: scanForward,
        ConsistentRead: consistent,
        ExclusiveStartKey: exclusiveStartKey,
      }));
      items.push(...(result.Items ?? []));
      exclusiveStartKey = result.LastEvaluatedKey;
    } while (exclusiveStartKey);
    return items;
  }

  async queryIndex(indexName, partitionName, partitionValue) {
    const items = [];
    let exclusiveStartKey;
    do {
      const result = await this.client.send(new QueryCommand({
        TableName: requireTableName(), IndexName: indexName,
        KeyConditionExpression: "#partition = :value",
        ExpressionAttributeNames: { "#partition": partitionName },
        ExpressionAttributeValues: { ":value": partitionValue },
        ExclusiveStartKey: exclusiveStartKey,
      }));
      items.push(...(result.Items ?? []));
      exclusiveStartKey = result.LastEvaluatedKey;
    } while (exclusiveStartKey);
    return items;
  }

  async settleAiCost(key, delta) {
    await this.client.send(new TransactWriteCommand({
      ClientRequestToken: crypto.randomUUID(),
      TransactItems: [{ Update: {
        TableName: requireTableName(), Key: key, UpdateExpression: "ADD nanoUsd :delta",
        ExpressionAttributeValues: { ":delta": delta },
      } }],
    }));
  }

  async transact(actions) {
    await this.client.send(new TransactWriteCommand({
      TransactItems: actions.map((action) => {
        if (action.put) return {
          Put: {
            TableName: requireTableName(),
            Item: action.put,
            ConditionExpression: action.conditionExpression,
            ExpressionAttributeNames: action.expressionAttributeNames,
          },
        };
        if (action.update) return {
          Update: {
            TableName: requireTableName(),
            ...action.update,
          },
        };
        if (action.delete) return {
          Delete: {
            TableName: requireTableName(),
            ...action.delete,
          },
        };
        throw new Error("Unsupported transaction action");
      }),
    }));
  }
}

export const store = new DynamoStore();
